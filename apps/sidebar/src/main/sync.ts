// Keeps this device's log and the hub's in step (the hub: hub/src/hub.ts, on neutron).
//
// This device's events are pushed until the hub acknowledges them; the list still waiting
// survives restarts. Everything the hub has that this device doesn't comes down, goes into the
// local log, and reaches the window like any other event. Screenshots travel with the events
// that use them. Being offline is normal: writes wait, and the connection retries with backoff.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import WebSocket from "ws";
import type { Attachment, Ev } from "$shared/model";
import type { EventLog } from "./store";

export interface SyncStatus {
  state: "off" | "connecting" | "online" | "offline";
  /** This device's events the hub hasn't confirmed yet. */
  pending: number;
  hub?: string;
  /** When the hub was last heard from. */
  lastSync?: string;
}

interface State {
  /** The hub's seq of the last event received. */
  cursor: number;
  pending: string[];
}

type HubMessage = { t: "events"; events: Ev[]; seq: number } | { t: "ack"; ids: string[] } | { t: "error"; message: string };

const PUSH_CHUNK = 500;
const MAX_RETRY = 30_000;
/** The hub pings every 30s; silence for longer than this means the connection is dead. */
const SILENCE = 75_000;

export interface SyncOptions {
  /** ws://host:port/sync */
  url: string;
  log: EventLog;
  onStatus?: (s: SyncStatus) => void;
  /** Something wrong that isn't just being offline. */
  onProblem?: (message: string) => void;
}

export class SyncClient {
  private ws: WebSocket | null = null;
  private state: State;
  private readonly stateFile: string;
  private readonly http: string;
  private retryMs = 1000;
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
    this.status = { state: "connecting", pending: this.state.pending.length, hub: o.url };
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
    this.retryMs = 1000;
    this.connect();
  }

  /** Resolves once everything received so far has been taken in (for tests). */
  settled(): Promise<void> {
    return this.incoming;
  }

  // ---- state ----

  private loadState(): State {
    try {
      const s = JSON.parse(readFileSync(this.stateFile, "utf8")) as State;
      if (typeof s.cursor === "number" && Array.isArray(s.pending)) return s;
    } catch {
      /* first sync */
    }
    // Never synced: everything in the log goes up (the hub ignores what it already has).
    return { cursor: 0, pending: this.o.log.events.map((e) => e.id) };
  }

  private saveState(): void {
    const tmp = `${this.stateFile}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.state));
    renameSync(tmp, this.stateFile);
  }

  private setStatus(patch: Partial<SyncStatus>): void {
    this.status = { ...this.status, ...patch, pending: this.state.pending.length };
    this.o.onStatus?.(this.status);
  }

  // ---- connection ----

  private connect(): void {
    if (this.stopped) return;
    this.drop();
    this.setStatus({ state: this.status.state === "online" ? "offline" : this.status.state });
    const ws = new WebSocket(this.o.url, { handshakeTimeout: 5000 });
    this.ws = ws;
    ws.on("open", () => {
      this.retryMs = 1000;
      this.inflight = false;
      ws.send(JSON.stringify({ t: "hello", device: this.o.log.device, after: this.state.cursor }));
      this.heard();
      this.setStatus({ state: "online" });
      this.flush();
    });
    ws.on("ping", () => this.heard());
    ws.on("message", (raw) => {
      this.heard();
      let msg: HubMessage;
      try {
        msg = JSON.parse(raw.toString()) as HubMessage;
      } catch {
        return this.o.onProblem?.("hub sent something that isn't JSON");
      }
      this.receive(msg);
    });
    ws.on("close", () => this.retry(ws));
    ws.on("error", () => this.retry(ws)); // close follows; offline is normal, not a problem
  }

  /** Close the current socket without it reporting back. */
  private drop(): void {
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    ws.removeAllListeners();
    ws.on("error", () => {}); // terminating mid-handshake emits one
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
    this.retryMs = Math.min(MAX_RETRY, this.retryMs * 2);
  }

  private heard(): void {
    this.status.lastSync = new Date().toISOString();
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    const ws = this.ws;
    this.silenceTimer = setTimeout(() => ws?.terminate(), SILENCE);
  }

  // ---- messages ----

  private receive(msg: HubMessage): void {
    if (msg.t === "events") {
      this.incoming = this.incoming.then(() => this.take(msg.events, msg.seq)).catch((e: Error) => this.o.onProblem?.(e.message));
    } else if (msg.t === "ack") {
      const done = new Set(msg.ids);
      this.state.pending = this.state.pending.filter((id) => !done.has(id));
      this.saveState();
      this.inflight = false;
      this.setStatus({});
      this.flush();
    } else if (msg.t === "error") {
      this.o.onProblem?.(`hub: ${msg.message}`);
    }
  }

  private async take(evs: Ev[], seq: number): Promise<void> {
    const fresh = evs.filter((e) => !this.o.log.timeline.has(e.id));
    // Fetch screenshots first, so an entry never shows up with its image missing.
    await Promise.all(fresh.flatMap(attachmentsOf).map((a) => this.download(a)));
    this.o.log.ingest(fresh);
    this.state.cursor = Math.max(this.state.cursor, seq);
    this.saveState();
    this.setStatus({});
  }

  /** Send the next batch of this device's unconfirmed events (one batch in flight at a time). */
  private flush(): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN || this.inflight || !this.state.pending.length) return;
    const evs = this.state.pending
      .slice(0, PUSH_CHUNK)
      .map((id) => this.o.log.timeline.get(id))
      .filter((e): e is Ev => !!e);
    if (!evs.length) {
      this.state.pending = this.state.pending.slice(PUSH_CHUNK); // ids we no longer hold
      this.saveState();
      return this.flush();
    }
    this.inflight = true;
    void Promise.all(evs.flatMap(attachmentsOf).map((a) => this.upload(a)))
      .catch((e: Error) => this.o.onProblem?.(`asset upload: ${e.message}`))
      .then(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: "push", events: evs }));
        else this.inflight = false;
      });
  }

  // ---- assets ----

  private async upload(a: Attachment): Promise<void> {
    const name = `${a.sha}.${a.ext}`;
    const path = join(this.o.log.assetsDir, name);
    if (!existsSync(path)) return;
    const head = await fetch(`${this.http}/assets/${name}`, { method: "HEAD" });
    if (head.ok) return;
    const res = await fetch(`${this.http}/assets/${name}`, { method: "PUT", body: readFileSync(path) });
    if (!res.ok) throw new Error(`${name}: ${res.status}`);
  }

  private async download(a: Attachment): Promise<void> {
    const name = `${a.sha}.${a.ext}`;
    const path = join(this.o.log.assetsDir, name);
    if (existsSync(path)) return;
    try {
      const res = await fetch(`${this.http}/assets/${name}`);
      if (!res.ok) throw new Error(`${res.status}`);
      const bytes = Buffer.from(await res.arrayBuffer());
      if (createHash("sha256").update(bytes).digest("hex") !== a.sha) throw new Error("hash mismatch");
      writeFileSync(`${path}.tmp`, bytes);
      renameSync(`${path}.tmp`, path);
    } catch (e) {
      this.o.onProblem?.(`asset ${name}: ${(e as Error).message}`); // the entry still comes through
    }
  }
}

function attachmentsOf(e: Ev): Attachment[] {
  return e.type === "create" ? (e.data.attachments ?? []) : [];
}
