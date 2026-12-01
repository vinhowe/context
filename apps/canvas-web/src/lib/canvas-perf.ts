import type { CanvasOverlaySnapshot } from "#lib/canvas-projection";
import type { CanvasBridge, CanvasViewportInspection } from "#lib/wasm/bridge";

export interface CanvasPerfSummary {
  frames: number;
  p50FrameMs: number;
  p90FrameMs: number;
  p95FrameMs: number;
  maxFrameMs: number;
  over10ms: number;
  over16ms: number;
  avgWasmPrepMs: number;
  maxWasmPrepMs: number;
  avgGpuRenderMs: number;
  maxGpuRenderMs: number;
  avgCpuMs: number;
  maxCpuMs: number;
}

export interface CanvasPerfSnapshot {
  fps: number;
  isIdle: boolean;
  lastFrameMs: number;
  maxFrameMs: number;
  lastCpuMs: number;
  stutterCount: number;
  samples: number[];
}

export interface CanvasPerfHandle {
  summary: () => CanvasPerfSummary;
  snapshot: (nowMs?: number) => CanvasPerfSnapshot;
  reset: () => void;
}

declare global {
  interface Window {
    __canvasPerf?: CanvasPerfHandle;
  }
}

const RING_CAPACITY = 120;
const ACTIVE_GAP_MAX_MS = 250;
const GRAPH_SAMPLES = 64;
const IDLE_THRESHOLD_MS = 350;
const STUTTER_THRESHOLD_MS = 16.7;

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return Number((sorted[idx] ?? 0).toFixed(2));
}

function statsOf(values: readonly number[]): { avg: number; max: number } {
  if (values.length === 0) return { avg: 0, max: 0 };
  let sum = 0;
  let max = 0;
  for (const v of values) {
    sum += v;
    if (v > max) max = v;
  }
  return { avg: Number((sum / values.length).toFixed(2)), max: Number(max.toFixed(2)) };
}

function summarizeGapWindow(samples: readonly number[]): { maxFrameMs: number; stutterCount: number } {
  let maxFrameMs = 0;
  let stutterCount = 0;
  for (const g of samples) {
    if (g > maxFrameMs) maxFrameMs = g;
    if (g > STUTTER_THRESHOLD_MS) stutterCount++;
  }
  return { maxFrameMs: Number(maxFrameMs.toFixed(1)), stutterCount };
}

function recentFpsFromSamples(samples: readonly number[]): number {
  const win = Math.min(samples.length, 16);
  if (win === 0) return 0;
  let sum = 0;
  for (let j = samples.length - win; j < samples.length; j++) sum += samples[j] ?? 0;
  return Math.min(240, Math.round(1000 / Math.max(sum / win, 1)));
}

/** Zero-allocation ring-buffer frame-phase profiler exposed as `window.__canvasPerf`. */
export class CanvasFrameProfiler {
  private readonly frameGaps = new Float64Array(RING_CAPACITY);
  private readonly wasmPreps = new Float64Array(RING_CAPACITY);
  private readonly gpuRenders = new Float64Array(RING_CAPACITY);
  private readonly cpuTotals = new Float64Array(RING_CAPACITY);
  private count = 0;
  private cursor = 0;
  private lastFrameTs = 0;

  record(sample: { nowMs: number; wasmPrepMs: number; gpuRenderMs: number; cpuMs: number }): void {
    const gap = this.lastFrameTs > 0 ? sample.nowMs - this.lastFrameTs : 0;
    this.lastFrameTs = sample.nowMs;
    const effectiveGap = gap > 0 && gap <= ACTIVE_GAP_MAX_MS ? gap : sample.cpuMs;
    const i = this.cursor;
    this.frameGaps[i] = effectiveGap;
    this.wasmPreps[i] = sample.wasmPrepMs;
    this.gpuRenders[i] = sample.gpuRenderMs;
    this.cpuTotals[i] = sample.cpuMs;
    this.cursor = (i + 1) % RING_CAPACITY;
    if (this.count < RING_CAPACITY) this.count++;
  }

  reset(): void {
    this.count = 0;
    this.cursor = 0;
    this.lastFrameTs = 0;
  }

  summary(): CanvasPerfSummary {
    const n = this.count;
    const gaps = Array.from(this.frameGaps.subarray(0, n)).sort((a, b) => a - b);
    const wasm = statsOf(Array.from(this.wasmPreps.subarray(0, n)));
    const gpu = statsOf(Array.from(this.gpuRenders.subarray(0, n)));
    const cpu = statsOf(Array.from(this.cpuTotals.subarray(0, n)));
    let over10ms = 0;
    let over16ms = 0;
    for (const g of gaps) {
      if (g > 10) over10ms++;
      if (g > 16.7) over16ms++;
    }
    return {
      frames: n,
      p50FrameMs: percentile(gaps, 0.5),
      p90FrameMs: percentile(gaps, 0.9),
      p95FrameMs: percentile(gaps, 0.95),
      maxFrameMs: percentile(gaps, 1),
      over10ms,
      over16ms,
      avgWasmPrepMs: wasm.avg,
      maxWasmPrepMs: wasm.max,
      avgGpuRenderMs: gpu.avg,
      maxGpuRenderMs: gpu.max,
      avgCpuMs: cpu.avg,
      maxCpuMs: cpu.max,
    };
  }

  snapshot(nowMs = performance.now()): CanvasPerfSnapshot {
    const k = Math.min(this.count, GRAPH_SAMPLES);
    const samples = new Array<number>(k);
    const start = (this.cursor - k + RING_CAPACITY) % RING_CAPACITY;
    for (let j = 0; j < k; j++) samples[j] = this.frameGaps[(start + j) % RING_CAPACITY] ?? 0;
    const { maxFrameMs, stutterCount } = summarizeGapWindow(samples);
    const isIdle = k === 0 || (this.lastFrameTs > 0 && nowMs - this.lastFrameTs > IDLE_THRESHOLD_MS);
    const lastIdx = (this.cursor - 1 + RING_CAPACITY) % RING_CAPACITY;
    const lastCpu = k > 0 ? this.cpuTotals[lastIdx] : 0;
    return {
      fps: isIdle ? 0 : recentFpsFromSamples(samples),
      isIdle,
      lastFrameMs: Number((samples[k - 1] ?? 0).toFixed(1)),
      maxFrameMs,
      lastCpuMs: Number((lastCpu ?? 0).toFixed(1)),
      stutterCount,
      samples,
    };
  }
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
  getView: () => CanvasOverlaySnapshot;
  setView: (next: CanvasOverlaySnapshot) => void;
  setZoomPercent: (pct: number) => void;
  getEditState: () => CanvasEditState;
  refreshWidgets: () => void;
  refreshFullOverlay: () => void;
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
      flushZoom(false);
      const edit = deps.getEditState();
      if (edit.isEditingAny) {
        const bridge = deps.getBridge();
        const el = deps.getCanvasEl();
        if (bridge && el) deps.setView(patchActiveEditOverlay(bridge, el, deps.getView(), edit));
        if (edit.hasActiveWidget) deps.refreshWidgets();
      }
      clearTimer();
      settleTimer = setTimeout(() => {
        settleTimer = null;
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
export function patchActiveEditOverlay(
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
export function patchHoverCursorOverlay(bridge: CanvasBridge, cur: CanvasOverlaySnapshot): CanvasOverlaySnapshot {
  const next = bridge.readSelectionOverlay();
  return next.hover_cursor !== cur.selectionOverlay.hover_cursor ? { ...cur, selectionOverlay: next } : cur;
}

/** Mount `window.__canvasInspect` and `window.__canvasPerf` diagnostic handles and return cleanup. */
export function mountCanvasDiagnostics(
  getBridge: () => CanvasBridge | null,
  profiler: CanvasFrameProfiler,
): () => void {
  if (typeof window === "undefined") return () => undefined;
  const inspect = (): CanvasViewportInspection => {
    const bridge = getBridge();
    if (!bridge) throw new Error("Canvas bridge not ready");
    return bridge.inspectViewport(window.devicePixelRatio || 1);
  };
  const perfHandle: CanvasPerfHandle = {
    summary: () => profiler.summary(),
    snapshot: (nowMs) => profiler.snapshot(nowMs),
    reset: () => profiler.reset(),
  };
  window.__canvasInspect = inspect;
  window.__canvasPerf = perfHandle;
  return () => {
    if (window.__canvasInspect === inspect) delete window.__canvasInspect;
    if (window.__canvasPerf === perfHandle) delete window.__canvasPerf;
  };
}
