import type { GuestAuthError } from "#lib/guest";
import type { CanvasBridge } from "#lib/wasm/bridge";
import { dismissAgentTurn, extractAgentTurnFromSyncMsg, notifyAgentTurnCommitted } from "./agent-turn-state.ts";
import { canvasApiUrl, canvasWsUrl } from "./host-config.ts";
import {
  DEFAULT_SNAPSHOT_CACHE,
  hydrateBoardSnapshot,
  persistBridgeSnapshot,
  readBridgeLastSeenSeq,
  type SnapshotCacheAdapter,
} from "./sync-hydrate.ts";
import { canvasCallVoid, staticCall, staticCallRaw } from "./wasm/client-delegates.ts";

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

type SyncTerminalReason = "deleted" | "expired" | "revoked" | "disposed";

type SyncIoState =
  | { kind: "idle"; attempt: number }
  | { kind: "hydrating"; abort: AbortController }
  | { kind: "connecting"; ws: WebSocket; gen: number; attempt: number }
  | { kind: "live"; ws: WebSocket; gen: number; receivedValidMessage: boolean; attempt: number }
  | { kind: "closing"; ws: WebSocket; gen: number; attempt: number }
  | { kind: "probing"; abort: AbortController; attempt: number }
  | { kind: "backoff"; timerId: number; attempt: number }
  | { kind: "terminal"; reason: SyncTerminalReason };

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

function safeCloseSocket(ws: WebSocket): void {
  try {
    ws.close();
  } catch {
    // Ignore close races on already-closing/closed sockets.
  }
}

function currentAttempt(state: SyncIoState): number {
  return state.kind === "hydrating" || state.kind === "terminal" ? 0 : state.attempt;
}

function cleanupIoState(state: SyncIoState, keepWs?: WebSocket): void {
  switch (state.kind) {
    case "idle":
    case "terminal":
      return;
    case "hydrating":
    case "probing":
      state.abort.abort();
      return;
    case "connecting":
    case "live":
    case "closing":
      if (state.ws !== keepWs) safeCloseSocket(state.ws);
      return;
    case "backoff":
      window.clearTimeout(state.timerId);
      return;
  }
}

function matchesSocket(state: SyncIoState, ws: WebSocket): boolean {
  return (state.kind === "connecting" || state.kind === "live" || state.kind === "closing") && state.ws === ws;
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
  private io: SyncIoState = { kind: "idle", attempt: 0 };
  private persistTimer: number | null = null;
  private lastPresenceMs = 0;
  private lastPresencePos: { x: number; y: number } | null = null;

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
    if (this.io.kind === "terminal") return;
    this.step({ type: "start" });
  }

  flushOutbox(): void {
    if (this.io.kind === "terminal") return;
    const pending = (): number => this.bridge.canvas.syncPendingCount();
    const active = this.io.kind === "connecting" || this.io.kind === "live" ? this.io : null;
    if (!active || active.ws.readyState !== WebSocket.OPEN) {
      this.step({ type: "outbox_flushed", pending_count: pending() });
      return;
    }
    for (const raw of this.bridge.drainSyncOutbox()) {
      try {
        active.ws.send(raw);
      } catch {
        this.step({ type: "ws_send_failed", socket_gen: active.gen, pending_count: pending() });
        return;
      }
    }
    this.step({ type: "outbox_flushed", pending_count: pending() });
  }

  sendPresence(screenX: number, screenY: number, visible: boolean, force = false): void {
    if (this.io.kind === "terminal") return;
    const now = performance.now();
    if (!this.updatePresenceThrottle({ x: screenX, y: screenY }, visible, force, now)) return;
    this.lastPresenceMs = now;
    this.bridge.canvas.queuePresence(screenX, screenY, visible);
    this.flushOutbox();
  }

  private updatePresenceThrottle(
    pos: { x: number; y: number },
    visible: boolean,
    force: boolean,
    now: number,
  ): boolean {
    if (!visible) {
      if (!force && !this.lastPresencePos) return false;
      this.lastPresencePos = null;
      return true;
    }
    if (!force && now - this.lastPresenceMs < PRESENCE_THROTTLE_MS) return false;
    const prev = this.lastPresencePos;
    if (!force && prev && Math.hypot(pos.x - prev.x, pos.y - prev.y) < PRESENCE_DEADBAND_PX) return false;
    this.lastPresencePos = pos;
    return true;
  }

  dispose(): void {
    if (this.io.kind === "terminal") return;
    const currentSeq = toSafeSeqNumber(readBridgeLastSeenSeq(this.bridge));
    this.step({ type: "stop", current_seq: currentSeq });
    this.transitionIo({ kind: "terminal", reason: "disposed" });
    dismissAgentTurn();
  }

  private transitionIo(next: SyncIoState, keepWs?: WebSocket): boolean {
    if (this.io.kind === "terminal") {
      cleanupIoState(next);
      return false;
    }
    const prev = this.io;
    this.io = next;
    cleanupIoState(prev, keepWs);
    if (next.kind === "terminal") this.clearPersistTimer();
    return true;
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
      start_hydration: () => {
        if (this.io.kind !== "terminal") void this.runHydration();
      },
      open_socket: (e) => {
        if (this.io.kind !== "terminal") this.openSocket(e.socket_gen);
      },
      close_socket: (e) => this.closeMatchingSocket(e.socket_gen),
      bridge_sync_connected: () => canvasCallVoid(this.bridge.canvas, "sync_connected"),
      bridge_sync_disconnected: () => canvasCallVoid(this.bridge.canvas, "sync_disconnected"),
      flush_outbox: () => this.flushOutbox(),
      notify_status: (e) => this.callbacks.onStatusChange(e.status, e.pending),
      notify_remote_update: () => this.callbacks.onRemoteUpdate(),
      schedule_reconnect: (e) => this.scheduleReconnect(e.delay_ms),
      cancel_reconnect_timer: () => {
        if (this.io.kind === "backoff") this.transitionIo({ kind: "idle", attempt: this.io.attempt });
      },
      schedule_persist: (e) => this.schedulePersist(e.delay_ms),
      cancel_persist_timer: () => this.clearPersistTimer(),
      persist_snapshot_now: () => this.persistSnapshotNow(),
      remove_cached_snapshot: () => void this.snapshotCache.remove(this.boardId).catch(() => undefined),
      probe_guest_auth: () => {
        if (this.io.kind !== "terminal") void this.probeGuestAuth();
      },
      notify_board_deleted: () => {
        if (this.transitionIo({ kind: "terminal", reason: "deleted" })) this.callbacks.onBoardDeleted?.();
      },
      notify_auth_error: (e) => {
        if (this.transitionIo({ kind: "terminal", reason: e.reason })) this.callbacks.onAuthError?.(e.reason);
      },
    };
    const fn = handlers[fx.type] as (e: SyncFsmEffect) => void;
    fn(fx);
  }

  private scheduleReconnect(delayMs: number): void {
    if (this.io.kind === "terminal") return;
    const attempt = currentAttempt(this.io) + 1;
    let timerId = 0;
    timerId = window.setTimeout(() => {
      if (this.io.kind !== "backoff" || this.io.timerId !== timerId) return;
      this.io = { kind: "idle", attempt: this.io.attempt };
      this.step({ type: "reconnect_timer_fired" });
    }, delayMs);
    this.transitionIo({ kind: "backoff", timerId, attempt });
  }

  private schedulePersist(delayMs: number): void {
    if (this.io.kind === "terminal") return;
    this.clearPersistTimer();
    this.persistTimer = window.setTimeout(() => {
      this.persistTimer = null;
      if (this.io.kind === "terminal") return;
      this.step({
        type: "persist_timer_fired",
        current_seq: toSafeSeqNumber(readBridgeLastSeenSeq(this.bridge)),
      });
    }, delayMs);
  }

  private persistSnapshotNow(): void {
    void persistBridgeSnapshot(this.bridge, this.boardId, this.snapshotCache).then((saved) => {
      if (saved > 0n && this.io.kind !== "terminal") {
        this.step({ type: "persist_completed", seq: toSafeSeqNumber(saved) });
      }
    });
  }

  private async runHydration(): Promise<void> {
    const abort = new AbortController();
    if (!this.transitionIo({ kind: "hydrating", abort })) return;
    let outcome = "skipped";
    try {
      outcome = await hydrateBoardSnapshot({
        bridge: this.bridge,
        boardId: this.boardId,
        isGuest: this.isGuest,
        isDisposed: () => abort.signal.aborted || this.io.kind === "terminal",
        onRemoteUpdate: this.callbacks.onRemoteUpdate,
        cache: this.snapshotCache,
        fetchFn: this.fetchFn,
        signal: abort.signal,
      });
    } catch {
      // Never wedge WebSocket connection on unexpected hydration failure.
    }
    if (this.io.kind !== "hydrating" || this.io.abort !== abort) return;
    const seq = toSafeSeqNumber(readBridgeLastSeenSeq(this.bridge));
    this.step({
      type: "hydration_finished",
      outcome: outcome === "deleted" ? "deleted" : "ready",
      current_seq: seq,
      persisted_seq: seq > 0 ? seq : null,
    });
  }

  private openSocket(gen: number): void {
    const attempt = currentAttempt(this.io);
    if (!this.transitionIo({ kind: "idle", attempt })) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(canvasWsUrl(this.boardId, this.isGuest));
    } catch {
      this.step({ type: "ws_construct_failed", socket_gen: gen });
      return;
    }
    if (!this.transitionIo({ kind: "connecting", ws, gen, attempt })) return;

    ws.addEventListener("open", () => {
      if (this.io.kind !== "connecting" || this.io.ws !== ws) return;
      this.transitionIo({ kind: "live", ws, gen, receivedValidMessage: false, attempt: this.io.attempt }, ws);
      this.step({ type: "ws_opened", socket_gen: gen });
    });

    ws.addEventListener("message", (event) => {
      if ((this.io.kind !== "connecting" && this.io.kind !== "live") || this.io.ws !== ws) return;
      if (typeof event.data !== "string") return;
      this.handleMessage(gen, event.data);
    });

    ws.addEventListener("close", (event) => {
      if (!matchesSocket(this.io, ws)) return;
      this.transitionIo({ kind: "idle", attempt: currentAttempt(this.io) }, ws);
      this.step({
        type: "ws_closed",
        socket_gen: gen,
        close_code: event.code,
        pending_count: this.bridge.canvas.syncPendingCount(),
      });
    });

    ws.addEventListener("error", () => {
      if (matchesSocket(this.io, ws)) this.closeMatchingSocket(gen);
    });
  }

  private closeMatchingSocket(gen: number): void {
    if ((this.io.kind !== "connecting" && this.io.kind !== "live") || this.io.gen !== gen) return;
    const { ws, attempt } = this.io;
    this.transitionIo({ kind: "closing", ws, gen, attempt }, ws);
    safeCloseSocket(ws);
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
    if (this.io.kind === "live" && this.io.gen === gen) {
      this.io.receivedValidMessage = true;
      this.io.attempt = 0;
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
    const abort = new AbortController();
    const attempt = currentAttempt(this.io);
    if (!this.transitionIo({ kind: "probing", abort, attempt })) return;
    let httpStatus: number | null = null;
    try {
      const fetchImpl = this.fetchFn ?? fetch;
      const res = await fetchImpl(canvasApiUrl("/api/session"), { cache: "no-store", signal: abort.signal });
      httpStatus = res.status;
    } catch {
      // Transient network hiccup; FSM retries with backoff.
    }
    if (this.io.kind !== "probing" || this.io.abort !== abort) return;
    this.step({ type: "guest_auth_probe_result", http_status: httpStatus });
  }

  private clearPersistTimer(): void {
    if (this.persistTimer !== null) {
      window.clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
  }
}
