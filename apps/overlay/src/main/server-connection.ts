import { WebSocket, type RawData } from "ws";
import type { ClientMessage, ServerMessage } from "@note-agent/shared";
import { SERVER_URL } from "./config.js";

type Listener = (msg: ServerMessage) => void;
/** A frame off the wire: a ServerMessage, or a correlated reply to `request` (passed through
 *  to the renderer as is; the preload types it). */
type Frame = Record<string, unknown>;

/** A frame as text. ws delivers one Buffer per message by default (binaryType "nodebuffer"). */
const frameText = (raw: RawData): string =>
  (Array.isArray(raw) ? Buffer.concat(raw) : raw instanceof ArrayBuffer ? Buffer.from(raw) : raw).toString();

/** Parse a frame; anything that isn't a JSON object is dropped. */
function parseFrame(raw: RawData): Frame | null {
  try {
    const msg: unknown = JSON.parse(frameText(raw));
    return typeof msg === "object" && msg !== null ? (msg as Frame) : null;
  } catch {
    return null;
  }
}

/** Persistent connection to the neutron server, with auto-reconnect. Lives in main. */
export class ServerConnection {
  private ws: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private reconnectTimer: NodeJS.Timeout | null = null;
  private closed = false;
  /** User actions sent while disconnected — flushed on reconnect so a brief neutron
   *  restart / reconnect window never silently swallows a capture. */
  private outbox: ClientMessage[] = [];
  private static readonly MAX_OUTBOX = 200;
  private statusCbs = new Set<(connected: boolean) => void>();
  /** In-flight request/response calls (widget get/put), keyed by correlation id. */
  private pending = new Map<number, (reply: Frame) => void>();
  private nextReqId = 1;
  connected = false;

  /** Subscribe to connection up/down transitions (for the renderer's offline indicator). */
  onStatus(cb: (connected: boolean) => void): void {
    this.statusCbs.add(cb);
  }

  private setConnected(c: boolean): void {
    if (this.connected === c) return;
    this.connected = c;
    for (const cb of this.statusCbs) cb(c);
  }

  connect(): void {
    if (this.ws) return;
    const ws = new WebSocket(SERVER_URL);
    this.ws = ws;

    ws.on("open", () => {
      this.setConnected(true);
      console.log(`[overlay] connected to ${SERVER_URL}`);
      this.send({ type: "hello", protocol: 1 });
      this.flush();
      this.startHeartbeat(ws);
    });
    ws.on("pong", () => (this.lastPong = Date.now()));
    ws.on("message", (raw) => {
      const msg = parseFrame(raw);
      if (!msg) return;
      // Correlated responses (widget get/put) resolve their caller and don't fan out.
      if (
        (msg.type === "widget.rows" || msg.type === "thread.result") &&
        typeof msg.id === "number" &&
        this.settle(msg.id, msg)
      ) {
        return;
      }
      for (const l of this.listeners) l(msg as ServerMessage);
    });
    ws.on("close", () => {
      this.setConnected(false);
      this.ws = null;
      this.stopHeartbeat();
      if (!this.closed) this.scheduleReconnect();
    });
    ws.on("error", (err) => {
      console.warn(`[overlay] ws error: ${err.message}`);
    });
  }

  /** A dead socket (sleep/wake, tailnet drop) can sit in readyState OPEN for minutes,
   *  swallowing writes. Ping every 10s; no pong for 25s → declare it dead so the
   *  indicator goes honest and reconnect + resend kick in. */
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private lastPong = 0;

  private startHeartbeat(ws: WebSocket): void {
    this.lastPong = Date.now();
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (Date.now() - this.lastPong > 25_000) {
        console.warn("[overlay] heartbeat lost — terminating stale connection");
        ws.terminate(); // 'close' fires -> reconnect + flush
        return;
      }
      try {
        ws.ping();
      } catch {
        /* close path handles it */
      }
    }, 10_000);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, 2000);
  }

  send(msg: ClientMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
      return;
    }
    // Disconnected: queue so the capture isn't lost. `hello` is re-sent on every open,
    // and `listRuns` is refreshed on connect, so neither needs queuing.
    if (msg.type === "hello" || msg.type === "listRuns") return;
    this.outbox.push(msg);
    if (this.outbox.length > ServerConnection.MAX_OUTBOX) this.outbox.shift();
  }

  /** Request/response over the socket (widget get/put). Resolves on the matching id. */
  request(msg: Record<string, unknown>, timeoutMs = 8000): Promise<Frame> {
    return new Promise((resolve) => {
      if (this.ws?.readyState !== WebSocket.OPEN) {
        resolve({ error: "disconnected", rows: [] });
        return;
      }
      const id = this.nextReqId++;
      this.pending.set(id, resolve);
      this.ws.send(JSON.stringify({ ...msg, id }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          resolve({ error: "timeout", rows: [] });
        }
      }, timeoutMs);
    });
  }

  /** Hand a correlated reply to the request waiting on its id; false if none is. */
  private settle(id: number, reply: Frame): boolean {
    const resolve = this.pending.get(id);
    if (!resolve) return false;
    resolve(reply);
    this.pending.delete(id);
    return true;
  }

  /** Deliver anything queued while disconnected, oldest first. */
  private flush(): void {
    if (this.ws?.readyState !== WebSocket.OPEN || this.outbox.length === 0) return;
    const pending = this.outbox;
    this.outbox = [];
    for (const m of pending) this.ws.send(JSON.stringify(m));
    console.log(`[overlay] flushed ${pending.length} queued message(s) on reconnect`);
  }

  on(listener: Listener): void {
    this.listeners.add(listener);
  }

  dispose(): void {
    this.closed = true;
    this.ws?.close();
  }
}
