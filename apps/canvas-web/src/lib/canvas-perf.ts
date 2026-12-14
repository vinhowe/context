import type { RendererDiagnostics, SurfaceRenderer } from "#lib/gpu/types";
import type { ResolvedBootSession } from "#lib/guest";
import type { ToolMode } from "#lib/input";
import type {
  CanvasBridge,
  CanvasViewportInspection,
  EditSessionView,
  PeerCursor,
  SelectionOverlayView,
  SemanticNode,
  VisibleConnector,
  VisibleSection,
} from "#lib/wasm/bridge";
import { canvasCallVoid } from "./wasm/client-delegates.ts";
import { EMPTY_SELECTION_OVERLAY } from "./wasm/types.ts";
import { CanvasFrameProfiler, type CanvasPerfHandle } from "./perf-profiler.ts";
import {
  createPerfBeaconFlusher,
  detectWebPlatform,
  observeLongAnimationFrames,
  perfBuildCommit,
  type PerfGesture,
  type PerfGpuSummaryInput,
} from "./perf-telemetry.ts";

export { CanvasFrameProfiler };

export interface CanvasOverlaySnapshot {
  remotePeers: PeerCursor[];
  visibleSections: VisibleSection[];
  visibleConnectors: VisibleConnector[];
  selectionOverlay: SelectionOverlayView;
  editSession: EditSessionView | null;
  semanticNodes: SemanticNode[];
}

export const EMPTY_OVERLAY_SNAPSHOT: CanvasOverlaySnapshot = {
  remotePeers: [],
  visibleSections: [],
  visibleConnectors: [],
  selectionOverlay: EMPTY_SELECTION_OVERLAY,
  editSession: null,
  semanticNodes: [],
};

export type InlineEditKind = "section" | "connector" | "widget";

/** Read screen-projected overlay slices from WASM, preserving existing semantic nodes. */
export function readOverlaySnapshot(
  bridge: CanvasBridge,
  canvasEl: HTMLCanvasElement,
  semanticNodes: SemanticNode[],
  viewportSize?: { width: number; height: number },
): CanvasOverlaySnapshot {
  const { w, h } = resolveViewportDims(canvasEl, viewportSize);
  bridge.hydrateVisibleLinkFavicons(w, h);
  return {
    remotePeers: bridge.readRemotePeers(),
    visibleSections: bridge.readVisibleSections(w, h),
    visibleConnectors: bridge.readVisibleConnectors(w, h),
    selectionOverlay: bridge.readSelectionOverlay(),
    editSession: bridge.readActiveEditSession(),
    semanticNodes,
  };
}

/** Sync active section/connector/widget inline-edit target to WASM and optionally mark dirty. */
export function syncInlineEdit(
  bridge: CanvasBridge | null,
  kind: InlineEditKind,
  id: string | null,
  markDirty?: () => void,
): string | null {
  if (bridge) {
    const op =
      kind === "section"
        ? "set_editing_section"
        : kind === "connector"
          ? "set_editing_connector"
          : "set_editing_widget";
    canvasCallVoid(bridge.canvas, op, { node_id: id });
  }
  markDirty?.();
  return id;
}

export interface CanvasEditState {
  isEditingAny: boolean;
  editingSectionId: string | null;
  editingConnectorId: string | null;
  hasActiveWidget: boolean;
}

export interface CameraHudSchedulerDeps {
  getBridge: () => CanvasBridge | null;
  getCanvasEl: () => HTMLCanvasElement | undefined;
  getViewportSize?: (() => { width: number; height: number }) | undefined;
  getView: () => CanvasOverlaySnapshot;
  setView: (next: CanvasOverlaySnapshot) => void;
  setZoomPercent: (pct: number) => void;
  getEditState: () => CanvasEditState;
  refreshWidgets: () => void;
  refreshComments?: (() => void) | undefined;
  refreshFullOverlay: () => void;
  onCameraMovingChange?: ((moving: boolean) => void) | undefined;
  onCameraSettled?: (() => void) | undefined;
}

const ZOOM_HUD_THROTTLE_MS = 80;
const CAMERA_SETTLE_DELAY_MS = 120;

function syncDragOverlaySnapshot(deps: CameraHudSchedulerDeps): void {
  const bridge = deps.getBridge();
  if (!bridge) return;
  const edit = deps.getEditState();
  let next = deps.getView();
  const nextSel = bridge.readSelectionOverlay();
  if (!selectionOverlayUnchanged(next.selectionOverlay, nextSel)) {
    next = { ...next, selectionOverlay: nextSel };
  }
  const el = deps.getCanvasEl();
  if (edit.isEditingAny && el) {
    next = patchActiveEditOverlay(bridge, el, next, { ...edit, viewportSize: deps.getViewportSize?.() });
  }
  if (next !== deps.getView()) deps.setView(next);
  if (edit.hasActiveWidget) deps.refreshWidgets();
  if (typeof bridge.canvas.frameOverlayFlags === "function" && (bridge.canvas.frameOverlayFlags() & 8) !== 0) {
    deps.refreshComments?.();
  }
}

function selectionOverlayUnchanged(
  prev: CanvasOverlaySnapshot["selectionOverlay"],
  next: CanvasOverlaySnapshot["selectionOverlay"],
): boolean {
  if (prev.hover_cursor !== next.hover_cursor) return false;
  if (prev.selected_ids.length !== next.selected_ids.length) return false;
  if (prev.can_group !== next.can_group || prev.can_ungroup !== next.can_ungroup) return false;
  for (let i = 0; i < prev.selected_ids.length; i++) {
    if (prev.selected_ids[i] !== next.selected_ids[i]) return false;
  }
  return true;
}

function syncCameraActiveOverlays(deps: CameraHudSchedulerDeps): void {
  const edit = deps.getEditState();
  if (edit.isEditingAny) {
    const bridge = deps.getBridge();
    const el = deps.getCanvasEl();
    if (bridge && el) {
      deps.setView(
        patchActiveEditOverlay(bridge, el, deps.getView(), { ...edit, viewportSize: deps.getViewportSize?.() }),
      );
    }
  }
  if (edit.hasActiveWidget) deps.refreshWidgets();
  const bridge = deps.getBridge();
  if (
    bridge &&
    typeof bridge.canvas.frameOverlayFlags === "function" &&
    (bridge.canvas.frameOverlayFlags() & 8) !== 0
  ) {
    deps.refreshComments?.();
  }
}

function createZoomEmitter(deps: Pick<CameraHudSchedulerDeps, "getBridge" | "setZoomPercent">) {
  let lastPct = -1;
  let lastEmitMs = 0;
  return {
    flush(force: boolean): void {
      const bridge = deps.getBridge();
      if (!bridge) return;
      const pct = Math.round(bridge.canvas.cameraZoom() * 100);
      if (pct === lastPct) return;
      const now = performance.now();
      if (!force && now - lastEmitMs < ZOOM_HUD_THROTTLE_MS) return;
      lastPct = pct;
      lastEmitMs = now;
      deps.setZoomPercent(pct);
    },
    sync(pct: number): void {
      lastPct = pct;
      lastEmitMs = performance.now();
    },
  };
}

/**
 * Decouples high-frequency 120Hz camera pan/zoom and pointer drags from Svelte DOM reconciliation & WASM JSON
 * round-trips: throttles HUD zoom percentage, coalesces drag overlay reads to 1/frame, and flushes once on settle.
 */
export function createCameraProjectionScheduler(deps: CameraHudSchedulerDeps) {
  const zoom = createZoomEmitter(deps);
  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  let isMoving = false;
  let dragOverlayPending = false;

  const setMoving = (next: boolean): void => {
    if (isMoving === next) return;
    isMoving = next;
    deps.onCameraMovingChange?.(next);
  };
  const clearTimer = (): void => {
    if (settleTimer !== null) clearTimeout(settleTimer);
    settleTimer = null;
  };
  const scheduleSettle = (): void => {
    clearTimer();
    settleTimer = setTimeout(() => {
      settleTimer = null;
      setMoving(false);
      zoom.flush(true);
      deps.refreshFullOverlay();
      deps.onCameraSettled?.();
    }, CAMERA_SETTLE_DELAY_MS);
  };

  return {
    onCameraMoved: (): void => {
      setMoving(true);
      zoom.flush(false);
      syncCameraActiveOverlays(deps);
      scheduleSettle();
    },
    onDragMoved: (): void => void (dragOverlayPending = true),
    flushDragOverlay: (): void => {
      if (!dragOverlayPending) return;
      dragOverlayPending = false;
      syncDragOverlaySnapshot(deps);
    },
    onHoverChanged: (): void => {
      const bridge = deps.getBridge();
      if (bridge) deps.setView(patchHoverCursorOverlay(bridge, deps.getView()));
    },
    syncZoomNow: (pct: number): void => zoom.sync(pct),
    dispose: (): void => {
      clearTimer();
      dragOverlayPending = false;
      setMoving(false);
    },
  };
}

/** Resolve viewport CSS dimensions preferring a ResizeObserver-cached size over forced layout reads. */
export function resolveViewportDims(
  canvasEl: HTMLCanvasElement,
  viewportSize?: { width: number; height: number },
): { w: number; h: number } {
  const w = viewportSize && viewportSize.width > 0 ? viewportSize.width : canvasEl.clientWidth;
  const h = viewportSize && viewportSize.height > 0 ? viewportSize.height : canvasEl.clientHeight;
  return { w, h };
}

/** Read only active editing overlays during camera motion (zero unused WASM JSON round-trips). */
function patchActiveEditOverlay(
  bridge: CanvasBridge,
  canvasEl: HTMLCanvasElement,
  cur: CanvasOverlaySnapshot,
  active: {
    editingSectionId: string | null;
    editingConnectorId: string | null;
    viewportSize?: { width: number; height: number } | undefined;
  },
): CanvasOverlaySnapshot {
  let next = cur;
  const { w, h } = resolveViewportDims(canvasEl, active.viewportSize);
  if (cur.editSession !== null) next = { ...next, editSession: bridge.readActiveEditSession() };
  if (active.editingSectionId !== null) {
    next = { ...next, visibleSections: bridge.readVisibleSections(w, h) };
  }
  if (active.editingConnectorId !== null) {
    next = { ...next, visibleConnectors: bridge.readVisibleConnectors(w, h) };
  }
  return next;
}

/** Update `selectionOverlay` on hover only when the CSS cursor actually changes. */
function patchHoverCursorOverlay(bridge: CanvasBridge, cur: CanvasOverlaySnapshot): CanvasOverlaySnapshot {
  const next = bridge.readSelectionOverlay();
  return next.hover_cursor !== cur.selectionOverlay.hover_cursor ? { ...cur, selectionOverlay: next } : cur;
}

export interface CanvasDiagnosticsOptions {
  el?: HTMLCanvasElement | undefined;
  getBoot?: (() => ResolvedBootSession) | undefined;
  getToolMode?: (() => ToolMode) | undefined;
  getRenderer?: (() => SurfaceRenderer | null) | undefined;
}

declare global {
  interface Window {
    __canvasInspect?: (() => CanvasViewportInspection) | undefined;
    __canvasGpu?: () => RendererDiagnostics | null;
  }
}

function attachInputLatencyListeners(
  el: HTMLCanvasElement,
  profiler: CanvasFrameProfiler,
  getToolMode: (() => ToolMode) | undefined,
  signal: AbortSignal,
): void {
  const pointerGesture = (buttons: number): PerfGesture => {
    if (buttons === 0) return "other";
    const mode = getToolMode?.();
    if (mode === "ink" || mode === "highlighter" || mode === "eraser") return "ink";
    return mode === "hand" ? "pan_zoom" : "drag";
  };
  const onWheel = (e: WheelEvent): void => profiler.noteInput(e.timeStamp, "pan_zoom");
  el.addEventListener("wheel", onWheel, { passive: true, signal });
  el.addEventListener("gesturechange", (e) => profiler.noteInput(e.timeStamp, "pan_zoom"), { passive: true, signal });
  el.addEventListener("pointerdown", (e) => profiler.noteInput(e.timeStamp, pointerGesture(e.buttons || 1)), {
    passive: true,
    signal,
  });
  el.addEventListener(
    "pointermove",
    (e) => {
      if (e.buttons !== 0) profiler.noteInput(e.timeStamp, pointerGesture(e.buttons));
    },
    { passive: true, signal },
  );
}

function toGpuSummary(diag: RendererDiagnostics | null): PerfGpuSummaryInput | null {
  if (!diag) return null;
  return {
    surfaceFormat: diag.surfaceFormat,
    toneMappingMode: diag.toneMappingMode,
    gpuErrorCount: diag.gpuErrorCount,
    lastGpuError: diag.lastGpuError,
    deviceLostReason: diag.deviceLostReason,
    failedLiveUploads: diag.liveFrames.failedUploads,
    lastUploadError: diag.liveFrames.lastUploadError,
    gpuPassBreakdown: diag.gpuPassBreakdown,
  };
}

/** Mount `window.__canvasInspect`, `window.__canvasPerf`, LoAF/input attribution, and idle `/api/perf` beacons. */
export function mountCanvasDiagnostics(
  getBridge: () => CanvasBridge | null,
  profiler: CanvasFrameProfiler,
  opts?: CanvasDiagnosticsOptions,
): () => void {
  if (typeof window === "undefined") return () => undefined;
  const ac = new AbortController();
  const inspect = (): CanvasViewportInspection => {
    const bridge = getBridge();
    if (!bridge) throw new Error("Canvas bridge not ready");
    return bridge.inspectViewport(window.devicePixelRatio || 1);
  };
  const gpuDiag = (): RendererDiagnostics | null => opts?.getRenderer?.()?.diagnostics?.() ?? null;
  const perfHandle: CanvasPerfHandle = {
    summary: () => profiler.summary(),
    snapshot: (nowMs) => profiler.snapshot(nowMs),
    hitches: () => profiler.hitches(),
    formatIssueContext: () => profiler.formatIssueContext(toGpuSummary(gpuDiag()), opts?.getBoot?.().boardId),
    reset: () => profiler.reset(),
  };
  window.__canvasInspect = inspect;
  window.__canvasPerf = perfHandle;
  window.__canvasGpu = gpuDiag;

  if (opts?.el) attachInputLatencyListeners(opts.el, profiler, opts.getToolMode, ac.signal);
  const stopLoaf = observeLongAnimationFrames((endTs, dur, script) => profiler.noteLoaf(endTs, dur, script));
  const flusher = createPerfBeaconFlusher({
    isGuest: () => opts?.getBoot?.().isGuest ?? false,
    resetWindow: () => profiler.markBeaconFlushed(),
    buildBeacon: () =>
      profiler.buildBeacon({
        platform: detectWebPlatform(),
        commit: perfBuildCommit(),
        boardId: opts?.getBoot?.().boardId,
        gpu: toGpuSummary(gpuDiag()),
      }),
  });
  profiler.setOnFrame(() => flusher.noteActivity());
  window.addEventListener("pagehide", () => flusher.flushNow(true), { signal: ac.signal });

  return () => {
    ac.abort();
    stopLoaf();
    profiler.setOnFrame(null);
    flusher.dispose();
    if (window.__canvasInspect === inspect) delete window.__canvasInspect;
    if (window.__canvasPerf === perfHandle) delete window.__canvasPerf;
    if (window.__canvasGpu === gpuDiag) delete window.__canvasGpu;
  };
}
