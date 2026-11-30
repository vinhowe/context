import type { GuestAuthError } from "#lib/guest";
import type { CanvasBridge } from "#lib/wasm/bridge";

export type SyncStatus = "idle" | "online" | "syncing" | "offline";

export interface SyncTransportCallbacks {
  onStatusChange: (status: SyncStatus, pending: number) => void;
  onRemoteUpdate: () => void;
  onAuthError?: (reason: GuestAuthError) => void;
  onBoardDeleted?: () => void;
}

export interface SyncTransportOptions {
  isGuest?: boolean;
  displayName?: string | null;
}

const PRESENCE_THROTTLE_MS = 33;
const PRESENCE_DEADBAND_PX = 1.5;
const INITIAL_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 8_000;
const CLOSE_CODE_EXPIRED = 4001;
const CLOSE_CODE_REVOKED = 4003;
const CLOSE_CODE_BOARD_DELETED = 4004;

function createSessionClientId(): string {
  try {
    return `web-${crypto.randomUUID().slice(0, 12)}`;
  } catch {
    return `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }
}

function buildSocketUrl(boardId: string, isGuest: boolean): string {
  if (!isGuest) {
    const params = new URLSearchParams(window.location.search);
    const override = params.get("server");
    if (override) {
      const base = override.replace(/\/+$/, "");
      return `${base}/ws/board/${encodeURIComponent(boardId)}`;
    }
  }
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/ws/board/${encodeURIComponent(boardId)}`;
}

/** Thin browser WebSocket transport driving Rust's sans-IO `SyncClient`. */
export class CanvasSyncTransport {
  private readonly bridge: CanvasBridge;
  private readonly boardId: string;
  private readonly callbacks: SyncTransportCallbacks;
  private readonly isGuest: boolean;
  private socket: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private backoffMs = INITIAL_BACKOFF_MS;
  private receivedServerMsg = false;
  private lastPresenceMs = 0;
  private lastPresencePos: { x: number; y: number } | null = null;
  private disposed = false;

  constructor(
    bridge: CanvasBridge,
    boardId: string,
    callbacks: SyncTransportCallbacks,
    options?: SyncTransportOptions,
  ) {
    this.bridge = bridge;
    this.boardId = boardId;
    this.callbacks = callbacks;
    this.isGuest = options?.isGuest ?? false;
    const clientId = createSessionClientId();
    const label = options?.displayName?.trim() ?? (this.isGuest ? "Guest" : "Web");
    bridge.canvas.setClientIdentity(clientId, label, this.isGuest ? "guest" : "web");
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
    this.emitStatus(this.receivedServerMsg);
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
    this.receivedServerMsg = false;
    this.emitStatus(false);
    const ws = new WebSocket(buildSocketUrl(this.boardId, this.isGuest));
    this.socket = ws;

    ws.addEventListener("open", () => {
      if (this.disposed || this.socket !== ws) return;
      this.bridge.canvas.syncConnected();
      this.flushOutbox();
    });

    ws.addEventListener("message", (event) => {
      if (this.disposed || this.socket !== ws || typeof event.data !== "string") return;
      this.receivedServerMsg = true;
      this.backoffMs = INITIAL_BACKOFF_MS;
      const changed = this.bridge.receiveSyncMsg(event.data);
      this.flushOutbox();
      if (changed) {
        this.callbacks.onRemoteUpdate();
      }
    });

    ws.addEventListener("close", (event) => {
      if (this.socket === ws) {
        this.socket = null;
        this.receivedServerMsg = false;
      }
      if (this.disposed) return;
      this.bridge.canvas.syncDisconnected();
      this.emitStatus(false);
      this.callbacks.onRemoteUpdate();
      this.handleCloseCode(event.code);
    });

    ws.addEventListener("error", () => {
      ws.close();
    });
  }

  private handleCloseCode(code: number): void {
    if (code === CLOSE_CODE_BOARD_DELETED) {
      this.disposed = true;
      this.callbacks.onBoardDeleted?.();
      return;
    }
    if (code === CLOSE_CODE_EXPIRED || code === CLOSE_CODE_REVOKED) {
      this.disposed = true;
      this.callbacks.onAuthError?.(code === CLOSE_CODE_EXPIRED ? "expired" : "revoked");
      return;
    }
    if (this.isGuest && code === 1006) {
      void this.probeGuestAuthBeforeReconnect();
      return;
    }
    this.scheduleReconnect();
  }

  private async probeGuestAuthBeforeReconnect(): Promise<void> {
    try {
      const res = await fetch("/api/session", { cache: "no-store" });
      if (res.status === 401 || res.status === 403) {
        this.disposed = true;
        this.callbacks.onAuthError?.("revoked");
        return;
      }
    } catch {
      // Transient network hiccup; retry with normal backoff.
    }
    this.scheduleReconnect();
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
