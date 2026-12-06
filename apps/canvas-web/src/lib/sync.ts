import type { GuestAuthError } from "#lib/guest";
import {
  DEFAULT_SNAPSHOT_CACHE,
  hydrateBoardSnapshot,
  persistBridgeSnapshot,
  readBridgeLastSeenSeq,
  type SnapshotCacheAdapter,
} from "./sync-hydrate.ts";
import type { CanvasBridge } from "#lib/wasm/bridge";
import { canvasCallVoid, staticCall, staticCallRaw } from "./wasm/client-delegates.ts";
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

type SyncFsmEffect =
  | { type: "start_hydration" }
  | { type: "open_socket"; socket_gen: number }
  | { type: "close_socket"; socket_gen: number }
  | { type: "bridge_sync_connected" }
  | { type: "bridge_sync_disconnected" }
  | { type: "flush_outbox" }
  | { type: "notify_status"; status: "offline" | "syncing" | "online"; pending: number }
  | { type: "notify_remote_update" }
  | { type: "schedule_reconnect"; delay_ms: number }
  | { type: "cancel_reconnect_timer" }
  | { type: "schedule_persist"; delay_ms: number }
  | { type: "cancel_persist_timer" }
  | { type: "persist_snapshot_now" }
  | { type: "remove_cached_snapshot" }
  | { type: "probe_guest_auth" }
  | { type: "notify_board_deleted" }
  | { type: "notify_auth_error"; reason: GuestAuthError; close_code: number };

interface SyncFsmStepEnvelope {
  state: unknown;
  effects: SyncFsmEffect[];
}

const PRESENCE_THROTTLE_MS = 33;
const PRESENCE_DEADBAND_PX = 1.5;

function createSessionClientId(): string {
  try {
    return `web-${crypto.randomUUID().slice(0, 12)}`;
  } catch {
    return `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }
}

function resolveDisplayName(options: SyncTransportOptions | undefined, isGuest: boolean): string {
  const trimmed = options?.displayName?.trim();
  if (trimmed) return trimmed;
  return isGuest ? "Guest" : "Web";
}

function toSafeSeqNumber(seq: bigint): number {
  const max = BigInt(Number.MAX_SAFE_INTEGER);
  return Number(seq > max ? max : seq < 0n ? 0n : seq);
}

/** Thin browser WebSocket adapter executing Rust's sans-IO `SyncTransportFsm`. */
export class CanvasSyncTransport implements CanvasSyncHandle {
  private readonly bridge: CanvasBridge;
  private readonly boardId: string;
  private readonly callbacks: SyncTransportCallbacks;
  private readonly isGuest: boolean;
  private readonly snapshotCache: SnapshotCacheAdapter;
  private readonly fetchFn: typeof fetch | undefined;
  private fsmJson: string;
  private socket: WebSocket | null = null;
  private socketGen = 0;
  private reconnectTimer: number | null = null;
  private persistTimer: number | null = null;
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
    this.isGuest = Boolean(options?.isGuest);
    this.snapshotCache = options?.snapshotCache ?? DEFAULT_SNAPSHOT_CACHE;
    this.fetchFn = options?.fetchFn;
    const canHydrate =
      this.fetchFn !== undefined ||
      (typeof window !== "undefined" && typeof window.fetch === "function") ||
      typeof indexedDB !== "undefined";
    this.fsmJson = staticCallRaw("sync_fsm_init", {
      config_json: JSON.stringify({ is_guest: this.isGuest, can_hydrate: canHydrate }),
    });
    canvasCallVoid(bridge.canvas, "set_client_identity", {
      client_id: createSessionClientId(),
      display_name: resolveDisplayName(options, this.isGuest),
      client_kind: this.isGuest ? "guest" : "web",
    });
  }

  start(): void {
    this.step({ type: "start" });
  }

  flushOutbox(): void {
    const ws = this.socket;
    const pending = (): number => this.bridge.canvas.syncPendingCount();
    if (ws?.readyState !== WebSocket.OPEN) {
      this.step({ type: "outbox_flushed", pending_count: pending() });
      return;
    }
    for (const raw of this.bridge.drainSyncOutbox()) {
      try {
        ws.send(raw);
      } catch {
        this.step({ type: "ws_send_failed", socket_gen: this.socketGen, pending_count: pending() });
        return;
      }
    }
    this.step({ type: "outbox_flushed", pending_count: pending() });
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
    const currentSeq = toSafeSeqNumber(readBridgeLastSeenSeq(this.bridge));
    this.disposed = true;
    this.step({ type: "stop", current_seq: currentSeq });
    dismissAgentTurn();
  }

  private step(event: Record<string, unknown>): void {
    const parsed = staticCall<SyncFsmStepEnvelope>("sync_fsm_step", {
      state_json: this.fsmJson,
      event_json: JSON.stringify(event),
    });
    if (parsed.state !== null && parsed.state !== undefined) {
      this.fsmJson = JSON.stringify(parsed.state);
    }
    for (const fx of parsed.effects) this.applyEffect(fx);
  }

  private applyEffect(fx: SyncFsmEffect): void {
    const handlers: { [K in SyncFsmEffect["type"]]: (e: Extract<SyncFsmEffect, { type: K }>) => void } = {
      start_hydration: () => void this.runHydration(),
      open_socket: (e) => this.openSocket(e.socket_gen),
      close_socket: (e) => {
        if (this.socketGen === e.socket_gen) this.closeActiveSocket();
      },
      bridge_sync_connected: () => canvasCallVoid(this.bridge.canvas, "sync_connected"),
      bridge_sync_disconnected: () => canvasCallVoid(this.bridge.canvas, "sync_disconnected"),
      flush_outbox: () => this.flushOutbox(),
      notify_status: (e) => this.callbacks.onStatusChange(e.status, e.pending),
      notify_remote_update: () => this.callbacks.onRemoteUpdate(),
      schedule_reconnect: (e) => this.scheduleReconnect(e.delay_ms),
      cancel_reconnect_timer: () => this.clearReconnectTimer(),
      schedule_persist: (e) => this.schedulePersist(e.delay_ms),
      cancel_persist_timer: () => this.clearPersistTimer(),
      persist_snapshot_now: () => this.persistSnapshotNow(),
      remove_cached_snapshot: () => void this.snapshotCache.remove(this.boardId).catch(() => undefined),
      probe_guest_auth: () => void this.probeGuestAuth(),
      notify_board_deleted: () => {
        this.disposed = true;
        this.callbacks.onBoardDeleted?.();
      },
      notify_auth_error: (e) => {
        this.disposed = true;
        this.callbacks.onAuthError?.(e.reason);
      },
    };
    const fn = handlers[fx.type] as (e: SyncFsmEffect) => void;
    fn(fx);
  }

  private scheduleReconnect(delayMs: number): void {
    this.clearReconnectTimer();
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.step({ type: "reconnect_timer_fired" });
    }, delayMs);
  }

  private schedulePersist(delayMs: number): void {
    this.clearPersistTimer();
    this.persistTimer = window.setTimeout(() => {
      this.persistTimer = null;
      this.step({
        type: "persist_timer_fired",
        current_seq: toSafeSeqNumber(readBridgeLastSeenSeq(this.bridge)),
      });
    }, delayMs);
  }

  private persistSnapshotNow(): void {
    void persistBridgeSnapshot(this.bridge, this.boardId, this.snapshotCache).then((saved) => {
      if (saved > 0n) this.step({ type: "persist_completed", seq: toSafeSeqNumber(saved) });
    });
  }

  private async runHydration(): Promise<void> {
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
    const seq = toSafeSeqNumber(readBridgeLastSeenSeq(this.bridge));
    this.step({
      type: "hydration_finished",
      outcome: outcome === "deleted" ? "deleted" : "ready",
      current_seq: seq,
      persisted_seq: seq > 0 ? seq : null,
    });
  }

  private openSocket(gen: number): void {
    this.closeActiveSocket();
    let ws: WebSocket;
    try {
      ws = new WebSocket(canvasWsUrl(this.boardId, this.isGuest));
    } catch {
      this.step({ type: "ws_construct_failed", socket_gen: gen });
      return;
    }
    this.socket = ws;
    this.socketGen = gen;

    ws.addEventListener("open", () => {
      this.step({ type: "ws_opened", socket_gen: gen });
    });

    ws.addEventListener("message", (event) => {
      if (this.socket !== ws || typeof event.data !== "string") return;
      this.handleMessage(gen, event.data);
    });

    ws.addEventListener("close", (event) => {
      if (this.socket === ws) this.socket = null;
      this.step({
        type: "ws_closed",
        socket_gen: gen,
        close_code: event.code,
        pending_count: this.bridge.canvas.syncPendingCount(),
      });
    });

    ws.addEventListener("error", () => {
      if (this.socket === ws) this.closeActiveSocket();
    });
  }

  private handleMessage(gen: number, raw: string): void {
    const metaTitle = staticCall<string | null>("extract_board_meta_title", { raw });
    if (metaTitle !== null) {
      this.callbacks.onBoardTitle?.(metaTitle);
      return;
    }
    if (!staticCall<boolean>("looks_like_sync_envelope", { text: raw })) return;
    const changed = this.bridge.receiveSyncMsg(raw);
    if (changed && !this.isGuest) {
      const turn = extractAgentTurnFromSyncMsg(raw);
      if (turn) notifyAgentTurnCommitted(this.boardId, turn.turnId, turn.opCount);
    }
    this.step({
      type: "ws_sync_frame_applied",
      socket_gen: gen,
      changed,
      current_seq: toSafeSeqNumber(readBridgeLastSeenSeq(this.bridge)),
      pending_count: this.bridge.canvas.syncPendingCount(),
    });
  }

  private async probeGuestAuth(): Promise<void> {
    let httpStatus: number | null = null;
    try {
      const fetchImpl = this.fetchFn ?? fetch;
      const res = await fetchImpl(canvasApiUrl("/api/session"), { cache: "no-store" });
      httpStatus = res.status;
    } catch {
      // Transient network hiccup; FSM retries with backoff.
    }
    this.step({ type: "guest_auth_probe_result", http_status: httpStatus });
  }

  private closeActiveSocket(): void {
    const ws = this.socket;
    this.socket = null;
    if (!ws) return;
    try {
      ws.close();
    } catch {
      // Ignore close races on already-closing/closed sockets.
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearPersistTimer(): void {
    if (this.persistTimer !== null) {
      window.clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
  }
}
