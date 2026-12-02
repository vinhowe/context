import type { SurfaceRenderer } from "./gpu/types.ts";
import { getCanvasHostConfig } from "./host-config.ts";
import {
  isLiveAppFrameWidget,
  type LiveAppFrameBridge,
  type LiveAppFrameSpec,
  type LiveAppFrameStatus,
  parseLiveFrameState,
} from "./live-frames.ts";
import type { VisibleWidget, WidgetRuntimeCommit } from "./wasm/widget-types.ts";
import { computeSettledZoomBucket } from "./zoom-bucket.ts";

const SNAPSHOT_SETTLE_MS = 1400;

export interface LiveFrameCoordinatorDeps {
  getRenderer: () => SurfaceRenderer | null;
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

function resolveFrameZoomFactor(
  settledZoomById: Map<string, number>,
  frame: { id: string; zoom: number; width: number; height: number },
  cameraMoving: boolean,
): number {
  const prev = settledZoomById.get(frame.id);
  if (cameraMoving) return prev ?? 1;
  const next = computeSettledZoomBucket({
    zoom: frame.zoom,
    worldWidth: frame.width,
    worldHeight: frame.height,
    dpr: globalThis.devicePixelRatio || 1,
    previous: prev,
  });
  settledZoomById.set(frame.id, next);
  return next;
}

function buildSingleLiveSpec(
  w: VisibleWidget,
  activeId: string | null,
  ctx: { cameraMoving: boolean; settledZoomById: Map<string, number> },
): LiveAppFrameSpec | null {
  if (!isLiveAppFrameWidget(w)) return null;
  const parsed = parseLiveFrameState(w.state_json);
  if (!parsed) return null;
  const z = Math.max(0.01, w.zoom);
  const width = Math.max(160, Math.min(1920, Math.round(parsed.viewport?.width ?? w.screen_width / z)));
  const height = Math.max(160, Math.min(1440, Math.round(parsed.viewport?.height ?? w.screen_height / z)));
  const zoomFactor = resolveFrameZoomFactor(
    ctx.settledZoomById,
    { id: w.node_id, zoom: z, width, height },
    ctx.cameraMoving,
  );
  return { frameId: w.node_id, url: parsed.url, width, height, zoomFactor, active: activeId === w.node_id };
}

function buildLiveSpecs(
  widgets: readonly VisibleWidget[],
  activeId: string | null,
  ctx: { tabActive: boolean; cameraMoving: boolean; settledZoomById: Map<string, number> },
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
  for (const id of ctx.settledZoomById.keys()) {
    if (!ids.has(id)) ctx.settledZoomById.delete(id);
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

function buildSpecSignature(specs: readonly LiveAppFrameSpec[]): string {
  return specs
    .map((s) => `${s.frameId}|${s.url}|${s.width}x${s.height}@${s.zoomFactor ?? 1}|${s.active ? 1 : 0}`)
    .join(";");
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
    void bridge.captureSnapshot(ctx.frameId).then((dataUrl) => {
      if (ctx.isDisposed() || !dataUrl) return;
      deps.updateWidgetRuntime({ nodeId: ctx.frameId, snapshotDataUrl: dataUrl });
      deps.onCommitUi();
    });
  }, SNAPSHOT_SETTLE_MS);
  timers.set(ctx.frameId, timer);
}

/** Coordinates Electron offscreen `WebContents` live frames, WebGPU uploads, and durable auto-snapshots. */
export function createLiveFrameCoordinator(deps: LiveFrameCoordinatorDeps): LiveFrameCoordinator {
  const bridge: LiveAppFrameBridge | null = getCanvasHostConfig().liveFrames;
  const statuses = new Map<string, LiveAppFrameStatus>();
  const settleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const settledZoomById = new Map<string, number>();
  let lastSpecSig = "";
  let disposed = false;

  const schedule = (frameId: string): void =>
    scheduleFrameAutoSnapshot(settleTimers, bridge, deps, { frameId, isDisposed: () => disposed });

  const unsubStatus = bridge?.onFrameStatus((status) => {
    if (disposed) return;
    statuses.set(status.frameId, status);
    deps.onStatusChange(new Map(statuses));
    if (status.phase === "live") {
      schedule(status.frameId);
    } else if (status.phase === "offline" || status.phase === "error") {
      cancelSettleTimer(settleTimers, status.frameId);
      deps.getRenderer()?.evictLiveFrame?.(status.frameId);
    }
  });

  const unsubVideo = bridge?.onFrameVideo((frame) => {
    const renderer = deps.getRenderer();
    if (disposed || !renderer?.uploadLiveVideoFrame) {
      frame.videoFrame.close();
      return;
    }
    renderer.uploadLiveVideoFrame(frame.frameId, frame.videoFrame, frame.seq);
    schedule(frame.frameId);
  });

  return {
    syncWidgets(widgets, activeId, tabActive, cameraMoving = false) {
      if (!bridge || disposed) return;
      const { specs, ids } = buildLiveSpecs(widgets, activeId, { tabActive, cameraMoving, settledZoomById });
      const sig = buildSpecSignature(specs);
      if (sig === lastSpecSig) return;
      lastSpecSig = sig;
      deps.getRenderer()?.retainLiveFrames?.(ids);
      bridge.syncFrames(specs);
    },
    captureNow(nodeId) {
      if (!bridge || disposed) return Promise.resolve(null);
      return bridge.captureSnapshot(nodeId);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const timer of settleTimers.values()) clearTimeout(timer);
      settleTimers.clear();
      settledZoomById.clear();
      unsubVideo?.();
      unsubStatus?.();
      bridge?.disposeAll();
    },
  };
}
