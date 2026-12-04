import { computeLiveDrawableSlice, isFullUvRect, type LiveDrawableSlice } from "./gpu/live-drawable-slice.ts";
import type { SurfaceRenderer } from "./gpu/types.ts";
import { getCanvasHostConfig } from "./host-config.ts";
import {
  isLiveAppFrameWidget,
  type LiveAppFrameBridge,
  type LiveAppFrameSlice,
  type LiveAppFrameSpec,
  type LiveAppFrameStatus,
  parseLiveFrameState,
  resolveLiveFrameViewport,
} from "./live-frames.ts";
import type { VisibleWidget, WidgetRuntimeCommit } from "./wasm/widget-types.ts";

const SNAPSHOT_SETTLE_MS = 1400;
const FALLBACK_VIEWPORT_W = 1440;
const FALLBACK_VIEWPORT_H = 900;

export interface LiveFrameCoordinatorDeps {
  getRenderer: () => SurfaceRenderer | null;
  getViewportSize?: (() => { width: number; height: number }) | undefined;
  updateWidgetRuntime: (commit: WidgetRuntimeCommit) => boolean;
  onStatusChange: (statuses: ReadonlyMap<string, LiveAppFrameStatus>) => void;
  onCommitUi: () => void;
}

export interface LiveFrameCoordinator {
  syncWidgets(
    widgets: readonly VisibleWidget[],
    activeId: string | null,
    tabActive: boolean,
    cameraMoving?: boolean,
  ): void;
  captureNow(nodeId: string): Promise<string | null>;
  dispose(): void;
}

interface BuildSpecsCtx {
  tabActive: boolean;
  cameraMoving: boolean;
  viewportW: number;
  viewportH: number;
  dpr: number;
  sliceById: Map<string, LiveDrawableSlice>;
}

function toFrameSlice(slice: LiveDrawableSlice, width: number, height: number, dpr: number): LiveAppFrameSlice {
  const { u0, v0, u1, v1 } = slice.uvRect;
  const cropX = Math.max(0, Math.round(u0 * width));
  const cropY = Math.max(0, Math.round(v0 * height));
  const cropW = Math.max(1, Math.min(width - cropX, Math.round((u1 - u0) * width)));
  const cropH = Math.max(1, Math.min(height - cropY, Math.round((v1 - v0) * height)));
  const uvRect = slice.isFull
    ? slice.uvRect
    : {
        u0: cropX / width,
        v0: cropY / height,
        u1: Math.min(1, (cropX + cropW) / width),
        v1: Math.min(1, (cropY + cropH) / height),
      };
  return { cropX, cropY, cropW, cropH, rasterScale: slice.rasterScale, dpr, uvRect };
}

function buildSingleLiveSpec(w: VisibleWidget, activeId: string | null, ctx: BuildSpecsCtx): LiveAppFrameSpec | null {
  if (!isLiveAppFrameWidget(w)) return null;
  const parsed = parseLiveFrameState(w.state_json);
  if (!parsed) return null;
  const z = Math.max(0.01, w.zoom);
  const { width, height } = resolveLiveFrameViewport(w.screen_width / z, w.screen_height / z);
  const nextSlice = computeLiveDrawableSlice({
    widget: w,
    viewportW: ctx.viewportW,
    viewportH: ctx.viewportH,
    dpr: ctx.dpr,
    cameraMoving: ctx.cameraMoving,
    previous: ctx.sliceById.get(w.node_id),
  });
  ctx.sliceById.set(w.node_id, nextSlice);
  const slice = toFrameSlice(nextSlice, width, height, ctx.dpr);
  return {
    frameId: w.node_id,
    url: parsed.url,
    width,
    height,
    zoomFactor: slice.rasterScale,
    slice,
    active: activeId === w.node_id,
  };
}

function buildLiveSpecs(
  widgets: readonly VisibleWidget[],
  activeId: string | null,
  ctx: BuildSpecsCtx,
): { specs: LiveAppFrameSpec[]; ids: Set<string> } {
  const specs: LiveAppFrameSpec[] = [];
  const ids = new Set<string>();
  if (!ctx.tabActive) return { specs, ids };
  for (const w of widgets) {
    const spec = buildSingleLiveSpec(w, activeId, ctx);
    if (!spec) continue;
    specs.push(spec);
    ids.add(spec.frameId);
  }
  for (const id of ctx.sliceById.keys()) {
    if (!ids.has(id)) ctx.sliceById.delete(id);
  }
  return { specs, ids };
}

function cancelSettleTimer(timers: Map<string, ReturnType<typeof setTimeout>>, frameId: string): void {
  const prev = timers.get(frameId);
  if (prev !== undefined) {
    clearTimeout(prev);
    timers.delete(frameId);
  }
}

function formatSliceSig(s: LiveAppFrameSpec): string {
  const sl = s.slice;
  if (!sl) return `${s.zoomFactor ?? 1}`;
  return `${sl.rasterScale}@${sl.dpr}:${sl.cropX},${sl.cropY},${sl.cropW}x${sl.cropH}`;
}

function buildSpecSignature(specs: readonly LiveAppFrameSpec[]): string {
  return specs
    .map((s) => `${s.frameId}|${s.url}|${s.width}x${s.height}|${formatSliceSig(s)}|${s.active ? 1 : 0}`)
    .join(";");
}

function closeVideoFrameSafely(videoFrame: VideoFrame): void {
  try {
    videoFrame.close();
  } catch {
    // Ignore close errors on already-closed VideoFrames.
  }
}

function pruneRemovedFrames(
  activeIds: ReadonlySet<string>,
  settleTimers: Map<string, ReturnType<typeof setTimeout>>,
  statuses: Map<string, LiveAppFrameStatus>,
  onStatusChange: (statuses: ReadonlyMap<string, LiveAppFrameStatus>) => void,
): void {
  for (const id of [...settleTimers.keys()]) {
    if (!activeIds.has(id)) cancelSettleTimer(settleTimers, id);
  }
  let removedStatus = false;
  for (const id of [...statuses.keys()]) {
    if (activeIds.has(id)) continue;
    statuses.delete(id);
    removedStatus = true;
  }
  if (removedStatus) onStatusChange(new Map(statuses));
}

function scheduleFrameAutoSnapshot(
  timers: Map<string, ReturnType<typeof setTimeout>>,
  bridge: LiveAppFrameBridge | null,
  deps: LiveFrameCoordinatorDeps,
  ctx: { frameId: string; isDisposed: () => boolean },
): void {
  if (!bridge || ctx.isDisposed()) return;
  cancelSettleTimer(timers, ctx.frameId);
  const timer = setTimeout(() => {
    timers.delete(ctx.frameId);
    if (ctx.isDisposed()) return;
    void bridge
      .captureSnapshot(ctx.frameId)
      .then((dataUrl) => {
        if (ctx.isDisposed() || !dataUrl) return;
        deps.updateWidgetRuntime({ nodeId: ctx.frameId, snapshotDataUrl: dataUrl });
        deps.onCommitUi();
      })
      .catch(() => undefined);
  }, SNAPSHOT_SETTLE_MS);
  timers.set(ctx.frameId, timer);
}

function resolveViewportMetrics(getViewportSize?: () => { width: number; height: number }): {
  viewportW: number;
  viewportH: number;
  dpr: number;
} {
  const vp = getViewportSize?.();
  return {
    viewportW: vp && vp.width > 0 ? vp.width : FALLBACK_VIEWPORT_W,
    viewportH: vp && vp.height > 0 ? vp.height : FALLBACK_VIEWPORT_H,
    dpr: Math.max(1, globalThis.devicePixelRatio || 1),
  };
}

/** Coordinates Electron offscreen `WebContents` live frames, WebGPU uploads, and durable auto-snapshots. */
export function createLiveFrameCoordinator(deps: LiveFrameCoordinatorDeps): LiveFrameCoordinator {
  const bridge: LiveAppFrameBridge | null = getCanvasHostConfig().liveFrames;
  const statuses = new Map<string, LiveAppFrameStatus>();
  const settleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const sliceById = new Map<string, LiveDrawableSlice>();
  let lastSpecSig = "";
  let disposed = false;
  const schedule = (id: string): void =>
    scheduleFrameAutoSnapshot(settleTimers, bridge, deps, { frameId: id, isDisposed: () => disposed });

  const unsubStatus = bridge?.onFrameStatus((status) => {
    if (disposed) return;
    statuses.set(status.frameId, status);
    deps.onStatusChange(new Map(statuses));
    if (status.phase === "live") {
      if (sliceById.get(status.frameId)?.isFull !== false) schedule(status.frameId);
    } else if (status.phase === "offline" || status.phase === "error") {
      cancelSettleTimer(settleTimers, status.frameId);
      deps.getRenderer()?.evictLiveFrame?.(status.frameId);
    }
  });

  const unsubVideo = bridge?.onFrameVideo((frame) => {
    const renderer = deps.getRenderer();
    if (disposed || !renderer?.uploadLiveVideoFrame) {
      closeVideoFrameSafely(frame.videoFrame);
      return;
    }
    try {
      renderer.uploadLiveVideoFrame(frame.frameId, frame.videoFrame, frame.seq, frame.uvRect);
    } catch {
      closeVideoFrameSafely(frame.videoFrame);
      return;
    }
    if (!frame.uvRect || isFullUvRect(frame.uvRect)) schedule(frame.frameId);
  });

  return {
    syncWidgets(widgets, activeId, tabActive, cameraMoving = false) {
      if (!bridge || disposed) return;
      const metrics = resolveViewportMetrics(deps.getViewportSize);
      const { specs, ids } = buildLiveSpecs(widgets, activeId, { tabActive, cameraMoving, sliceById, ...metrics });
      const sig = buildSpecSignature(specs);
      if (sig === lastSpecSig) return;
      lastSpecSig = sig;
      pruneRemovedFrames(ids, settleTimers, statuses, deps.onStatusChange);
      deps.getRenderer()?.retainLiveFrames?.(ids);
      bridge.syncFrames(specs);
    },
    captureNow: (nodeId) => (!bridge || disposed ? Promise.resolve(null) : bridge.captureSnapshot(nodeId)),
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const timer of settleTimers.values()) clearTimeout(timer);
      settleTimers.clear();
      statuses.clear();
      sliceById.clear();
      unsubVideo?.();
      unsubStatus?.();
      bridge?.disposeAll();
    },
  };
}
