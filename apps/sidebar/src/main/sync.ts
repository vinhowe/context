// Keeps this device's log and the hub's in step (the hub: hub/src/hub.ts, on neutron; the
// protocol: @note-agent/hub/protocol).
//
// This device's events are pushed until the hub acknowledges them; the list still waiting
// survives restarts. Everything the hub has that this device doesn't comes down, goes into the
// local log, and reaches the window like any other event. Screenshots travel with the events
// that use them. Being offline is normal: writes wait, and the connection retries with backoff.
// The hub names its log; one that names another log than before was started again (server.ts).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import WebSocket from "ws";
import type { ClientMessage, HubMessage } from "@note-agent/hub/protocol";
import type { Server, SyncStatus } from "$shared/ipc";
import type { Ev } from "$shared/model";
import { writeAtomic } from "./files.js";
import type { EventLog } from "./store.js";
import { attachmentsOf, downloadAsset, uploadAsset } from "./sync-assets.js";

interface State {
  /** The hub's seq of the last event received. */
  cursor: number;
  pending: string[];
  /** The name of the hub's log, as first heard. */
  hub?: string;
}

const PUSH_CHUNK = 500;
const FIRST_RETRY_MS = 1000;
const MAX_RETRY_MS = 30_000;
const HANDSHAKE_MS = 5000;
/** The hub pings every 30s; silence for longer than this means the connection is dead. */
const SILENCE_MS = 75_000;

export interface SyncOptions {
  /** ws://host:port/sync */
  url: string;
  log: EventLog;
  /** Which of neutron's hubs it is, for the status (none: a test's). */
  server?: Server;
  onStatus?: (s: SyncStatus) => void;
  /** Something wrong that isn't just being offline. */
  onProblem?: (message: string) => void;
  /** The hub's log isn't the one this device's copy came from (sync has stopped). */
  onStartedAgain?: () => void;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const text = (raw: WebSocket.RawData) =>
  (Array.isArray(raw) ? Buffer.concat(raw) : raw instanceof ArrayBuffer ? Buffer.from(raw) : raw).toString("utf8");

/** What each kind of hub message must carry, as far as this client relies on it. */
const SHAPES: Partial<Record<string, (m: Partial<Record<string, unknown>>) => boolean>> = {
  events: (m) =>
    Array.isArray(m.events) && typeof m.seq === "number" && (m.hub === undefined || typeof m.hub === "string"),
  ack: (m) => Array.isArray(m.ids),
  error: (m) => typeof m.message === "string",
};

/** The hub's message, checked; null if it isn't one. */
function parseHubMessage(raw: string): HubMessage<Ev> | null {
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof m !== "object" || m === null) return null;
  const fields = m as Partial<Record<string, unknown>>;
  const shape = typeof fields.t === "string" ? SHAPES[fields.t] : undefined;
  return shape?.(fields) ? (m as HubMessage<Ev>) : null;
}

export class SyncClient {
  private ws: WebSocket | null = null;
  private state: State;
  private readonly stateFile: string;
  private readonly http: string;
  private retryMs = FIRST_RETRY_MS;
  private retryTimer: NodeJS.Timeout | null = null;
  private silenceTimer: NodeJS.Timeout | null = null;
  private inflight = false;
  private stopped = false;
  /** Incoming batches are handled one at a time, in order. */
  private incoming: Promise<void> = Promise.resolve();
  status: SyncStatus;

  constructor(private readonly o: SyncOptions) {
    this.stateFile = join(o.log.dir, "sync.json");
    this.http = o.url.replace(/^ws/, "http").replace(/\/sync$/, "");
    this.state = this.loadState();
    this.status = {
      state: "connecting",
      pending: this.state.pending.length,
      ...(o.server ? { server: o.server } : {}),
    };
    o.log.onChange((evs, origin) => {
      if (origin !== "local") return;
      this.state.pending.push(...evs.map((e) => e.id));
      this.saveState();
      this.setStatus({});
      this.flush();
    });
  }

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.drop();
  }

  /** Try now (back from sleep, network changed) instead of waiting out the backoff. */
  kick(): void {
    if (this.stopped || this.ws?.readyState === WebSocket.OPEN) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retryMs = FIRST_RETRY_MS;
    this.connect();
  }

  // ---- state ----

  private loadState(): State {
    try {
      const s = JSON.parse(readFileSync(this.stateFile, "utf8")) as Partial<State>;
      if (typeof s.cursor === "number" && Array.isArray(s.pending))
        return { cursor: s.cursor, pending: s.pending, ...(typeof s.hub === "string" ? { hub: s.hub } : {}) };
    } catch {
      /* first sync */
    }
    // Never synced: everything in the log goes up (the hub ignores what it already has).
    return { cursor: 0, pending: this.o.log.events.map((e) => e.id) };
  }

  private saveState(): void {
    writeAtomic(this.stateFile, JSON.stringify(this.state));
  }

  private setStatus(patch: Partial<SyncStatus>): void {
    this.status = { ...this.status, ...patch, pending: this.state.pending.length };
    this.o.onStatus?.(this.status);
  }

  // ---- connection ----

  private send(ws: WebSocket, msg: ClientMessage<Ev>): void {
    ws.send(JSON.stringify(msg));
  }

  private connect(): void {
    if (this.stopped) return;
    this.drop();
    this.setStatus({ state: this.status.state === "online" ? "offline" : this.status.state });
    const ws = new WebSocket(this.o.url, { handshakeTimeout: HANDSHAKE_MS });
    this.ws = ws;
    ws.on("open", () => {
      this.retryMs = FIRST_RETRY_MS;
      this.inflight = false;
      this.send(ws, { t: "hello", device: this.o.log.device, after: this.state.cursor });
      this.heard();
      this.setStatus({ state: "online" });
      this.flush();
    });
    ws.on("ping", () => {
      this.heard();
    });
    ws.on("message", (raw) => {
      this.heard();
      const msg = parseHubMessage(text(raw));
      if (msg) this.receive(msg);
      else this.o.onProblem?.("hub sent something that isn't a message");
    });
    ws.on("close", () => {
      this.retry(ws);
    });
    ws.on("error", () => {
      this.retry(ws); // close follows; offline is normal, not a problem
    });
  }

  /** Close the current socket without it reporting back. */
  private drop(): void {
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    ws.removeAllListeners();
    ws.on("error", () => undefined); // terminating mid-handshake emits one
    ws.terminate();
  }

  private retry(ws: WebSocket): void {
    if (ws !== this.ws) return;
    this.ws = null;
    this.inflight = false;
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.setStatus({ state: "offline" });
    if (this.stopped || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, this.retryMs);
    this.retryMs = Math.min(MAX_RETRY_MS, this.retryMs * 2);
  }

  private heard(): void {
    this.status.lastSync = new Date().toISOString();
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    const ws = this.ws;
    this.silenceTimer = setTimeout(() => ws?.terminate(), SILENCE_MS);
  }

  // ---- messages ----

  private receive(msg: HubMessage<Ev>): void {
    switch (msg.t) {
      case "events":
        if (this.startedAgain(msg.hub)) return;
        this.incoming = this.incoming
          .then(() => this.take(msg.events, msg.seq))
          .catch((e: unknown) => this.o.onProblem?.(errorText(e)));
        return;
      case "ack": {
        const done = new Set(msg.ids);
        this.state.pending = this.state.pending.filter((id) => !done.has(id));
        this.saveState();
        this.inflight = false;
        this.setStatus({});
        this.flush();
        return;
      }
      case "error":
        this.o.onProblem?.(`hub: ${msg.message}`);
        return;
      case "behind": // (only a push that says where it follows hears this: main's never do)
        return;
    }
  }

  /** Whether the hub's log is another than the one first heard (then sync stops and says so). */
  private startedAgain(hub: string | undefined): boolean {
    if (hub === undefined || hub === this.state.hub) return false;
    if (this.state.hub === undefined) {
      this.state.hub = hub;
      this.saveState();
      return false;
    }
    this.stop();
    this.o.onStartedAgain?.();
    return true;
  }

  private async take(evs: Ev[], seq: number): Promise<void> {
    const fresh = evs.filter((e) => !this.o.log.timeline.has(e.id));
    // Fetch screenshots first, so an entry never shows up with its image missing. A failed
    // download is reported, and the entry still comes through.
    const downloads = fresh.flatMap(attachmentsOf).map((a) => downloadAsset(this.http, this.o.log.assetsDir, a));
    for (const r of await Promise.allSettled(downloads))
      if (r.status === "rejected") this.o.onProblem?.(`asset ${errorText(r.reason)}`);
    this.o.log.ingest(fresh);
    this.state.cursor = Math.max(this.state.cursor, seq);
    this.saveState();
    this.setStatus({});
  }

  /** Send the next batch of this device's unconfirmed events (one batch in flight at a time). */
  private flush(): void {
    const ws = this.ws;
    if (ws?.readyState !== WebSocket.OPEN || this.inflight || !this.state.pending.length) return;
    const events = this.state.pending.slice(0, PUSH_CHUNK).flatMap((id) => this.o.log.timeline.get(id) ?? []);
    if (!events.length) {
      this.state.pending = this.state.pending.slice(PUSH_CHUNK); // ids we no longer hold
      this.saveState();
      this.flush();
      return;
    }
    this.inflight = true;
    void Promise.all(events.flatMap(attachmentsOf).map((a) => uploadAsset(this.http, this.o.log.assetsDir, a)))
      .catch((e: unknown) => this.o.onProblem?.(`asset upload: ${errorText(e)}`))
      .then(() => {
        if (ws.readyState === WebSocket.OPEN) this.send(ws, { t: "push", events });
        else this.inflight = false;
      });
  }
}
