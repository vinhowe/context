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
  connected = false;

  connect(): void {
    if (this.ws) return;
    const ws = new WebSocket(SERVER_URL);
    this.ws = ws;

    ws.on("open", () => {
      this.connected = true;
      console.log(`[overlay] connected to ${SERVER_URL}`);
      this.send({ type: "hello", protocol: 1 });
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
    }
  }

  on(listener: Listener): void {
    this.listeners.add(listener);
  }

  dispose(): void {
    this.closed = true;
    this.ws?.close();
  }
}
