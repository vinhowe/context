// The sync hub: one append-only copy of every device's events (SQLite), handed out in the order
// received.
//
// It doesn't interpret events (any JSON object with an id, a time and a type will do, but not one
// in the envelope before vocabulary 2, with a `v`: an old client's), so it never needs changing
// when the event vocabulary grows. Each stored event gets a sequence number
// in arrival order; a device asks for everything after the last number it has, then hears new
// events as they arrive. Devices push their own events until acknowledged; resending is harmless.
//
// WebSocket, at /sync (JSON messages; types in protocol.ts):
//   → { t: "hello", device, after }   after: the last seq this device has (0 for none)
//   ← { t: "events", events, seq, hub }  everything after `after` (at least one batch, maybe
//                                      empty), then each new batch, live; seq is the seq of the
//                                      batch's last event, hub names this log (see protocol.ts)
//   → { t: "push", events, after? }   this device's new events (after: the seq they follow)
//   ← { t: "ack", ids }               stored (or already were)
//   ← { t: "behind", seq, after }     a push after `after` when the log was at `seq`: not stored
// HTTP, for scripts and agents (http.ts):
//   GET  /health                      { events, devices, hub }
//   GET  /events?after=N              { events, seq, hub }
//   POST /events  { events }          a push; { ids, seq }
//   PUT  /assets/<sha256>.<ext>       the bytes (must hash to the name); GET / HEAD likewise
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { IssueStore } from "@context/issues";
import { DeploymentTracker } from "./deployments.ts";
import { handler, MAX_BODY, type HttpContext } from "./http.ts";
import type { Fetcher } from "./pagefetch.ts";
import { Previews } from "./previews.ts";
import { parseClientMessage, type HubEvent, type HubMessage } from "./protocol.ts";
import { AssetStore, EventStore } from "./store.ts";
import { TailscaleResolver } from "./tailscale.ts";

export type { HubEvent, HubMessage } from "./protocol.ts";

export interface HubOptions {
  dir: string;
  /** Separate directory for the repo-backed issue store (defaults to `<dir>/issues`). */
  issuesDir?: string;
  /** Optional explicit `.git` directory for build-ancestry verification checks. */
  gitDir?: string;
  port?: number;
  host?: string;
  log?: (line: string) => void;
  /** How link previews reach the web (tests stand one in). */
  fetch?: Fetcher;
  /** Tailscale WhoIs resolver override (tests inject a mock UDS resolver). */
  tailscale?: TailscaleResolver;
}

export interface Hub {
  port: number;
  close(): Promise<void>;
}

const CHUNK = 1000;
const HEARTBEAT_MS = 30_000;

interface Peer {
  device?: string;
  /** Caught up, so it should hear new events live. */
  ready: boolean;
  alive: boolean;
}

function send(ws: WebSocket, msg: HubMessage): void {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

/** The WebSocket side: catch-up on hello, live relay, acks. */
class Relay {
  readonly peers = new Map<WebSocket, Peer>();
  private readonly events: EventStore;
  private readonly say: (line: string) => void;

  constructor(events: EventStore, say: (line: string) => void) {
    this.events = events;
    this.say = say;
  }

  /** Store what's new and tell every caught-up device. Returns the ids taken. */
  accept(incoming: unknown[], from: string): string[] {
    const { fresh, ids } = this.events.accept(incoming);
    this.tell(fresh, from);
    return ids;
  }

  /** A push that says where it follows: whole, or `behind` (or refused), nothing stored. */
  private acceptAfter(ws: WebSocket, after: number, incoming: unknown[], from: string): void {
    const r = this.events.acceptAfter(after, incoming);
    if ("behind" in r) return send(ws, { t: "behind", seq: r.behind, after });
    if ("refused" in r) return send(ws, { t: "error", message: r.refused });
    send(ws, { t: "ack", ids: r.fresh.map((e) => e.id) });
    this.tell(r.fresh, from);
  }

  private tell(fresh: HubEvent[], from: string): void {
    if (fresh.length) {
      const msg: HubMessage = { t: "events", events: fresh, seq: this.events.seq, hub: this.events.hub };
      for (const [ws, p] of this.peers) if (p.ready) send(ws, msg);
      this.say(`+${fresh.length} from ${from} (seq ${this.events.seq})`);
    }
  }

  connect(ws: WebSocket): void {
    const peer: Peer = { ready: false, alive: true };
    this.peers.set(ws, peer);
    ws.on("pong", () => (peer.alive = true));
    ws.on("message", (raw: Buffer) => {
      this.receive(ws, peer, raw.toString());
    });
    ws.on("close", () => {
      this.peers.delete(ws);
      if (peer.device) this.say(`${peer.device} disconnected`);
    });
  }

  private receive(ws: WebSocket, peer: Peer, raw: string): void {
    const msg = parseClientMessage(raw);
    if (!msg) return send(ws, { t: "error", message: "not a message" });
    if (msg.t === "push" && msg.after !== undefined)
      return this.acceptAfter(ws, msg.after, msg.events, peer.device ?? "?");
    if (msg.t === "push") return send(ws, { t: "ack", ids: this.accept(msg.events, peer.device ?? "?") });
    peer.device = msg.device;
    this.say(`${msg.device} connected, has ${msg.after} of ${this.events.seq}`);
    for (const batch of this.events.catchUp(msg.after, CHUNK)) send(ws, { t: "events", ...batch });
    peer.ready = true;
  }

  /** Drop connections that stopped answering (a laptop that went to sleep mid-connection). */
  sweep(): void {
    for (const [ws, peer] of this.peers) {
      if (!peer.alive) {
        ws.terminate();
        continue;
      }
      peer.alive = false;
      ws.ping();
    }
  }
}

export async function createHub(opts: HubOptions): Promise<Hub> {
  const say = opts.log ?? ((l: string) => console.log(`[hub] ${l}`));
  const events = new EventStore(opts.dir, say);
  const relay = new Relay(events, say);
  const assets = new AssetStore(join(opts.dir, "assets"));
  const issues = new IssueStore(opts.issuesDir ?? join(opts.dir, "issues"));
  const deployments = new DeploymentTracker(issues.dir, opts.gitDir);
  const tailscale = opts.tailscale ?? new TailscaleResolver();
  const ctx: HttpContext = {
    events,
    assets,
    issues,
    deployments,
    tailscale,
    previews: new Previews(join(opts.dir, "previews.jsonl"), assets, opts.fetch),
    accept: (incoming, from) => relay.accept(incoming, from),
    devices: () => [...relay.peers.values()].flatMap((p) => (p.device ? [p.device] : [])),
  };

  const server = createServer(handler(ctx, say));
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_BODY });
  server.on("upgrade", (req, socket, head) => {
    if (new URL(req.url ?? "/", "http://hub").pathname !== "/sync") return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      relay.connect(ws);
    });
  });
  const heartbeat = setInterval(() => {
    relay.sweep();
  }, HEARTBEAT_MS);

  const host = opts.host ?? "0.0.0.0";
  await new Promise<void>((resolve) => server.listen(opts.port ?? 9330, host, resolve));
  const port = (server.address() as AddressInfo).port;
  say(`listening on ${host}:${port}`);

  let closing: Promise<void> | null = null;
  return {
    port,
    // (Once, however many times asked: the log can be closed only the once.)
    close: () =>
      (closing ??= new Promise<void>((resolve) => {
        clearInterval(heartbeat);
        for (const ws of relay.peers.keys()) ws.terminate();
        wss.close();
        server.close(() => {
          events.close();
          resolve();
        });
        // (Kept-alive HTTP connections would hold it open.)
        server.closeAllConnections();
      })),
  };
}
