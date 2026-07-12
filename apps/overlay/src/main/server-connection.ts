import { WebSocket } from "ws";
import type { ClientMessage, ServerMessage } from "@note-agent/shared";
import { SERVER_URL } from "./config.js";

type Listener = (msg: ServerMessage) => void;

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
  connected = false;

  connect(): void {
    if (this.ws) return;
    const ws = new WebSocket(SERVER_URL);
    this.ws = ws;

    ws.on("open", () => {
      this.connected = true;
      console.log(`[overlay] connected to ${SERVER_URL}`);
      this.send({ type: "hello", protocol: 1 });
      this.flush();
    });
    ws.on("message", (raw) => {
      let msg: ServerMessage;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      for (const l of this.listeners) l(msg);
    });
    ws.on("close", () => {
      this.connected = false;
      this.ws = null;
      if (!this.closed) this.scheduleReconnect();
    });
    ws.on("error", (err) => {
      console.warn(`[overlay] ws error: ${err.message}`);
    });
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, 2000);
  }

  send(msg: ClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
      return;
    }
    // Disconnected: queue so the capture isn't lost. `hello` is re-sent on every open,
    // and `listRuns` is refreshed on connect, so neither needs queuing.
    if (msg.type === "hello" || msg.type === "listRuns") return;
    this.outbox.push(msg);
    if (this.outbox.length > ServerConnection.MAX_OUTBOX) this.outbox.shift();
  }

  /** Deliver anything queued while disconnected, oldest first. */
  private flush(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this.outbox.length === 0) return;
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
