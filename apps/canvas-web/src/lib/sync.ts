import type { CanvasBridge } from "#lib/wasm/bridge";

export type SyncStatus = "idle" | "online" | "syncing" | "offline";

export interface SyncTransportCallbacks {
  onStatusChange: (status: SyncStatus, pending: number) => void;
  onRemoteUpdate: () => void;
}

const PRESENCE_THROTTLE_MS = 33;
const PRESENCE_DEADBAND_PX = 1.5;
const INITIAL_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 8_000;

function createSessionClientId(): string {
  try {
    return `web-${crypto.randomUUID().slice(0, 12)}`;
  } catch {
    return `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }
}

function buildSocketUrl(boardId: string): string {
  const params = new URLSearchParams(window.location.search);
  const override = params.get("server");
  if (override) {
    const base = override.replace(/\/+$/, "");
    return `${base}/ws/board/${encodeURIComponent(boardId)}`;
  }
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/ws/board/${encodeURIComponent(boardId)}`;
}

/** Thin browser WebSocket transport driving Rust's sans-IO `SyncClient`. */
export class CanvasSyncTransport {
  private readonly bridge: CanvasBridge;
  private readonly boardId: string;
  private readonly callbacks: SyncTransportCallbacks;
  private socket: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private backoffMs = INITIAL_BACKOFF_MS;
  private lastPresenceMs = 0;
  private lastPresencePos: { x: number; y: number } | null = null;
  private disposed = false;

  constructor(bridge: CanvasBridge, boardId: string, callbacks: SyncTransportCallbacks) {
    this.bridge = bridge;
    this.boardId = boardId;
    this.callbacks = callbacks;
    const clientId = createSessionClientId();
    bridge.canvas.setClientIdentity(clientId, "Web");
  }

  start(): void {
    this.connect();
  }

  flushOutbox(): void {
    const ws = this.socket;
    if (ws?.readyState !== WebSocket.OPEN) {
      this.emitStatus(false);
      return;
    }
    const messages = this.bridge.drainSyncOutbox();
    for (const raw of messages) {
      ws.send(raw);
    }
    this.emitStatus(true);
  }

  sendPresence(screenX: number, screenY: number, visible: boolean, force = false): void {
    const now = performance.now();
    if (visible) {
      if (!force && now - this.lastPresenceMs < PRESENCE_THROTTLE_MS) return;
      if (
        !force &&
        this.lastPresencePos &&
        Math.hypot(screenX - this.lastPresencePos.x, screenY - this.lastPresencePos.y) < PRESENCE_DEADBAND_PX
      ) {
        return;
      }
      this.lastPresencePos = { x: screenX, y: screenY };
    } else {
      if (!force && !this.lastPresencePos) return;
      this.lastPresencePos = null;
    }
    this.lastPresenceMs = now;
    this.bridge.canvas.queuePresence(screenX, screenY, visible);
    this.flushOutbox();
  }

  dispose(): void {
    this.disposed = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.socket?.close();
    this.socket = null;
  }

  private connect(): void {
    if (this.disposed) return;
    this.emitStatus(false);
    const ws = new WebSocket(buildSocketUrl(this.boardId));
    this.socket = ws;

    ws.addEventListener("open", () => {
      if (this.disposed || this.socket !== ws) return;
      this.backoffMs = INITIAL_BACKOFF_MS;
      this.bridge.canvas.syncConnected();
      this.flushOutbox();
    });

    ws.addEventListener("message", (event) => {
      if (this.disposed || typeof event.data !== "string") return;
      const changed = this.bridge.receiveSyncMsg(event.data);
      this.flushOutbox();
      if (changed) {
        this.callbacks.onRemoteUpdate();
      }
    });

    ws.addEventListener("close", () => {
      if (this.socket === ws) this.socket = null;
      if (this.disposed) return;
      this.bridge.canvas.syncDisconnected();
      this.emitStatus(false);
      this.callbacks.onRemoteUpdate();
      this.scheduleReconnect();
    });

    ws.addEventListener("error", () => {
      ws.close();
    });
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, MAX_BACKOFF_MS);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private emitStatus(isOpen: boolean): void {
    const pending = this.bridge.canvas.syncPendingCount();
    const status: SyncStatus = !isOpen ? "offline" : pending > 0 ? "syncing" : "online";
    this.callbacks.onStatusChange(status, pending);
  }
}
