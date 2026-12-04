import type { GuestAuthError } from "#lib/guest";
import {
  DEFAULT_SNAPSHOT_CACHE,
  hydrateBoardSnapshot,
  persistBridgeSnapshot,
  readBridgeLastSeenSeq,
  type SnapshotCacheAdapter,
} from "./sync-hydrate.ts";
import type { CanvasBridge } from "#lib/wasm/bridge";
import { getCanvasClientDelegates } from "./wasm/client-delegates.ts";
import { dismissAgentTurn, extractAgentTurnFromSyncMsg, notifyAgentTurnCommitted } from "./agent-turn-state.ts";
import { canvasApiUrl, canvasWsUrl } from "./host-config.ts";

export type SyncStatus = "idle" | "online" | "syncing" | "offline";

export interface CanvasSyncHandle {
  start(): void;
  flushOutbox(): void;
  sendPresence(screenX: number, screenY: number, visible: boolean, force?: boolean): void;
  dispose(): void;
}

export interface SyncTransportCallbacks {
  onStatusChange: (status: SyncStatus, pending: number) => void;
  onRemoteUpdate: () => void;
  onAuthError?: (reason: GuestAuthError) => void;
  onBoardDeleted?: () => void;
  onBoardTitle?: (title: string) => void;
}

export interface SyncTransportOptions {
  isGuest?: boolean;
  displayName?: string | null;
  snapshotCache?: SnapshotCacheAdapter | undefined;
  fetchFn?: typeof fetch | undefined;
}

const PRESENCE_THROTTLE_MS = 33;
const PRESENCE_DEADBAND_PX = 1.5;
const INITIAL_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 8_000;
const CLOSE_CODE_EXPIRED = 4001;
const CLOSE_CODE_REVOKED = 4003;
const CLOSE_CODE_BOARD_DELETED = 4004;

function extractBoardMetaTitle(raw: string): string | null {
  const wasmExtract = getCanvasClientDelegates().extractBoardMetaTitle;
  if (wasmExtract) return wasmExtract(raw) ?? null;
  if (!raw.includes('"board_meta"')) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const rec = parsed as { type?: unknown; title?: unknown };
    if (rec.type !== "board_meta" || typeof rec.title !== "string") return null;
    const trimmed = rec.title.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

function classifyCloseDisposition(code: number): number {
  const wasmClassify = getCanvasClientDelegates().classifySyncCloseCode;
  if (wasmClassify) return wasmClassify(code);
  if (code === CLOSE_CODE_EXPIRED) return 1;
  if (code === CLOSE_CODE_REVOKED) return 2;
  if (code === CLOSE_CODE_BOARD_DELETED) return 3;
  return 0;
}

function isTerminalAuthHttp(status: number): boolean {
  const wasmClassify = getCanvasClientDelegates().classifySyncHttpStatus;
  if (wasmClassify) {
    const d = wasmClassify(status);
    return d === 1 || d === 2;
  }
  return status === 401 || status === 403;
}

function createSessionClientId(): string {
  try {
    return `web-${crypto.randomUUID().slice(0, 12)}`;
  } catch {
    return `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }
}

function buildSocketUrl(boardId: string, isGuest: boolean): string {
  return canvasWsUrl(boardId, isGuest);
}

function resolveDisplayName(options: SyncTransportOptions | undefined, isGuest: boolean): string {
  const trimmed = options?.displayName?.trim();
  if (trimmed) return trimmed;
  return isGuest ? "Guest" : "Web";
}

/** Thin browser WebSocket transport driving Rust's sans-IO `SyncClient`. */
export class CanvasSyncTransport implements CanvasSyncHandle {
  private readonly bridge: CanvasBridge;
  private readonly boardId: string;
  private readonly callbacks: SyncTransportCallbacks;
  private readonly isGuest: boolean;
  private readonly snapshotCache: SnapshotCacheAdapter;
  private readonly fetchFn: typeof fetch | undefined;
  private socket: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private persistTimer: number | null = null;
  private lastPersistedSeq = 0n;
  private backoffMs = INITIAL_BACKOFF_MS;
  private receivedServerMsg = false;
  private lastPresenceMs = 0;
  private lastPresencePos: { x: number; y: number } | null = null;
  private started = false;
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
    this.isGuest = Boolean(options?.isGuest);
    this.snapshotCache = options?.snapshotCache ?? DEFAULT_SNAPSHOT_CACHE;
    this.fetchFn = options?.fetchFn;
    bridge.canvas.setClientIdentity(
      createSessionClientId(),
      resolveDisplayName(options, this.isGuest),
      this.isGuest ? "guest" : "web",
    );
  }

  start(): void {
    if (this.disposed || this.started) return;
    this.started = true;
    const canHydrate =
      this.fetchFn !== undefined || typeof window.fetch === "function" || typeof indexedDB !== "undefined";
    if (!canHydrate) {
      this.connect();
      return;
    }
    void this.hydrateAndConnect();
  }

  private async hydrateAndConnect(): Promise<void> {
    let outcome = "skipped";
    try {
      outcome = await hydrateBoardSnapshot({
        bridge: this.bridge,
        boardId: this.boardId,
        isGuest: this.isGuest,
        isDisposed: () => this.disposed,
        onRemoteUpdate: this.callbacks.onRemoteUpdate,
        cache: this.snapshotCache,
        fetchFn: this.fetchFn,
      });
    } catch {
      // Never wedge WebSocket connection on unexpected hydration failure.
    }
    if (this.disposed) return;
    if (outcome === "deleted") {
      this.disposed = true;
      this.callbacks.onBoardDeleted?.();
      return;
    }
    this.lastPersistedSeq = readBridgeLastSeenSeq(this.bridge);
    this.connect();
  }

  private schedulePersistSnapshot(): void {
    if (this.disposed || this.persistTimer !== null) return;
    const seq = readBridgeLastSeenSeq(this.bridge);
    if (seq <= 0n || seq === this.lastPersistedSeq) return;
    this.persistTimer = window.setTimeout(() => {
      this.persistTimer = null;
      if (this.disposed) return;
      void persistBridgeSnapshot(this.bridge, this.boardId, this.snapshotCache).then((saved) => {
        if (saved > 0n) this.lastPersistedSeq = saved;
      });
    }, 2000);
  }

  flushOutbox(): void {
    const ws = this.socket;
    if (ws?.readyState !== WebSocket.OPEN) {
      this.emitStatus(false);
      return;
    }
    const messages = this.bridge.drainSyncOutbox();
    for (const raw of messages) {
      try {
        ws.send(raw);
      } catch {
        this.closeSocketSafely(ws);
        this.emitStatus(false);
        return;
      }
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
    if (!this.disposed && readBridgeLastSeenSeq(this.bridge) > this.lastPersistedSeq) {
      void persistBridgeSnapshot(this.bridge, this.boardId, this.snapshotCache);
    }
    this.disposed = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.persistTimer !== null) {
      window.clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    dismissAgentTurn();
    this.socket?.close();
    this.socket = null;
  }

  private closeSocketSafely(ws: WebSocket | null): void {
    if (!ws) return;
    try {
      ws.close();
    } catch {
      // Ignore close races on already-closing/closed sockets.
    }
  }

  private removeCachedSnapshot(): void {
    void this.snapshotCache.remove(this.boardId).catch(() => undefined);
  }

  private connect(): void {
    if (this.disposed) return;
    if (this.socket) {
      const stale = this.socket;
      this.socket = null;
      this.closeSocketSafely(stale);
    }
    this.receivedServerMsg = false;
    this.emitStatus(false);
    let ws: WebSocket;
    try {
      ws = new WebSocket(buildSocketUrl(this.boardId, this.isGuest));
    } catch {
      this.scheduleReconnect();
      return;
    }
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
      const metaTitle = extractBoardMetaTitle(event.data);
      if (metaTitle !== null) {
        this.callbacks.onBoardTitle?.(metaTitle);
        return;
      }
      const changed = this.bridge.receiveSyncMsg(event.data);
      if (changed && !this.isGuest) {
        const turn = extractAgentTurnFromSyncMsg(event.data);
        if (turn) notifyAgentTurnCommitted(this.boardId, turn.turnId, turn.opCount);
      }
      this.flushOutbox();
      if (changed) {
        this.callbacks.onRemoteUpdate();
        this.schedulePersistSnapshot();
      }
    });

    ws.addEventListener("close", (event) => {
      if (this.socket !== ws) return;
      this.socket = null;
      this.receivedServerMsg = false;
      if (this.disposed) return;
      this.bridge.canvas.syncDisconnected();
      this.emitStatus(false);
      this.callbacks.onRemoteUpdate();
      this.handleCloseCode(event.code);
    });

    ws.addEventListener("error", () => {
      this.closeSocketSafely(ws);
    });
  }

  private handleCloseCode(code: number): void {
    const disposition = classifyCloseDisposition(code);
    if (disposition === 3) {
      this.disposed = true;
      this.removeCachedSnapshot();
      this.callbacks.onBoardDeleted?.();
      return;
    }
    if (disposition === 1 || disposition === 2) {
      this.disposed = true;
      this.removeCachedSnapshot();
      this.callbacks.onAuthError?.(disposition === 1 ? "expired" : "revoked");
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
      const fetchImpl = this.fetchFn ?? fetch;
      const res = await fetchImpl(canvasApiUrl("/api/session"), { cache: "no-store" });
      if (this.disposed) return;
      if (isTerminalAuthHttp(res.status)) {
        this.disposed = true;
        this.removeCachedSnapshot();
        this.callbacks.onAuthError?.("revoked");
        return;
      }
    } catch {
      // Transient network hiccup; retry with normal backoff.
    }
    if (!this.disposed) this.scheduleReconnect();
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
