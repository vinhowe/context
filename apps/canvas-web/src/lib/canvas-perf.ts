import type { CanvasOverlaySnapshot } from "#lib/canvas-projection";
import type { RendererDiagnostics, SurfaceRenderer } from "#lib/gpu/types";
import type { ResolvedBootSession } from "#lib/guest";
import type { ToolMode } from "#lib/input";
import type { CanvasBridge, CanvasViewportInspection } from "#lib/wasm/bridge";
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

export interface CanvasEditState {
  isEditingAny: boolean;
  editingSectionId: string | null;
  editingConnectorId: string | null;
  hasActiveWidget: boolean;
}

export interface CameraHudSchedulerDeps {
  getBridge: () => CanvasBridge | null;
  getCanvasEl: () => HTMLCanvasElement | undefined;
  getView: () => CanvasOverlaySnapshot;
  setView: (next: CanvasOverlaySnapshot) => void;
  setZoomPercent: (pct: number) => void;
  getEditState: () => CanvasEditState;
  refreshWidgets: () => void;
  refreshFullOverlay: () => void;
  onCameraMovingChange?: ((moving: boolean) => void) | undefined;
}

const ZOOM_HUD_THROTTLE_MS = 80;
const CAMERA_SETTLE_DELAY_MS = 120;

/**
 * Decouples high-frequency 120Hz camera pan/zoom from Svelte DOM reconciliation & WASM JSON round-trips:
 * throttles HUD zoom percentage, skips inactive overlay serialization while moving, and flushes once on settle.
 */
export function createCameraProjectionScheduler(deps: CameraHudSchedulerDeps) {
  let lastZoomPct = -1;
  let lastZoomEmitMs = 0;
  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  let isMoving = false;

  const setMoving = (next: boolean): void => {
    if (isMoving === next) return;
    isMoving = next;
    deps.onCameraMovingChange?.(next);
  };

  const flushZoom = (force: boolean): void => {
    const bridge = deps.getBridge();
    if (!bridge) return;
    const pct = Math.round(bridge.canvas.cameraZoom() * 100);
    if (pct === lastZoomPct) return;
    const now = performance.now();
    if (!force && now - lastZoomEmitMs < ZOOM_HUD_THROTTLE_MS) return;
    lastZoomPct = pct;
    lastZoomEmitMs = now;
    deps.setZoomPercent(pct);
  };

  const clearTimer = (): void => {
    if (settleTimer !== null) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
  };

  return {
    onCameraMoved(): void {
      setMoving(true);
      flushZoom(false);
      const edit = deps.getEditState();
      if (edit.isEditingAny) {
        const bridge = deps.getBridge();
        const el = deps.getCanvasEl();
        if (bridge && el) deps.setView(patchActiveEditOverlay(bridge, el, deps.getView(), edit));
      }
      if (edit.hasActiveWidget) deps.refreshWidgets();
      clearTimer();
      settleTimer = setTimeout(() => {
        settleTimer = null;
        setMoving(false);
        flushZoom(true);
        deps.refreshFullOverlay();
      }, CAMERA_SETTLE_DELAY_MS);
    },
    onHoverChanged(): void {
      const bridge = deps.getBridge();
      if (bridge) deps.setView(patchHoverCursorOverlay(bridge, deps.getView()));
    },
    syncZoomNow(pct: number): void {
      lastZoomPct = pct;
      lastZoomEmitMs = performance.now();
    },
    dispose(): void {
      clearTimer();
      setMoving(false);
    },
  };
}

/** Observe a canvas element's CSS dimensions without triggering layout reads in the RAF render loop. */
export function observeCanvasViewportSize(el: HTMLCanvasElement): {
  size: { width: number; height: number };
  dispose: () => void;
} {
  const size = { width: el.clientWidth, height: el.clientHeight };
  const sync = (): void => {
    size.width = el.clientWidth;
    size.height = el.clientHeight;
  };
  const obs = typeof ResizeObserver !== "undefined" ? new ResizeObserver(sync) : null;
  obs?.observe(el);
  return { size, dispose: () => obs?.disconnect() };
}

/** Cache a canvas element's `left`/`top` bounding rect via `ResizeObserver` + scroll/resize invalidation. */
export function createCanvasRectCache(
  el: HTMLCanvasElement,
  signal: AbortSignal,
): {
  read: () => { left: number; top: number };
  dispose: () => void;
} {
  let cached: { left: number; top: number } | null = null;
  const invalidate = (): void => {
    cached = null;
  };
  const obs = typeof ResizeObserver !== "undefined" ? new ResizeObserver(invalidate) : null;
  obs?.observe(el);
  window.addEventListener("resize", invalidate, { passive: true, signal });
  window.addEventListener("scroll", invalidate, { passive: true, capture: true, signal });
  return {
    read: () => {
      if (cached) return cached;
      const r = el.getBoundingClientRect();
      cached = { left: r.left, top: r.top };
      return cached;
    },
    dispose: () => {
      obs?.disconnect();
      cached = null;
    },
  };
}

/** Read only active editing overlays during camera motion (zero unused WASM JSON round-trips). */
function patchActiveEditOverlay(
  bridge: CanvasBridge,
  canvasEl: HTMLCanvasElement,
  cur: CanvasOverlaySnapshot,
  active: { editingSectionId: string | null; editingConnectorId: string | null },
): CanvasOverlaySnapshot {
  let next = cur;
  if (cur.editSession !== null) next = { ...next, editSession: bridge.readActiveEditSession() };
  if (active.editingSectionId !== null) {
    next = { ...next, visibleSections: bridge.readVisibleSections(canvasEl.clientWidth, canvasEl.clientHeight) };
  }
  if (active.editingConnectorId !== null) {
    next = { ...next, visibleConnectors: bridge.readVisibleConnectors(canvasEl.clientWidth, canvasEl.clientHeight) };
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
