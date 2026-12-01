import { hashString64 } from "./gpu/image-assets.ts";
import { isHostDarkTheme } from "./gpu/html-snapshot-capture.ts";
import type { SurfaceRenderer } from "./gpu/types.ts";
import { getCanvasHostConfig } from "./host-config.ts";
import {
  isLiveAppFrameWidget,
  LIVE_WIDGET_SANDBOX_URL,
  type LiveAppFrameBridge,
  type LiveAppFrameSpec,
  type LiveAppFrameStatus,
  parseLiveFrameState,
} from "./live-frames.ts";
import type { VisibleWidget, WidgetRuntimeCommit } from "./wasm/widget-types.ts";
import { buildWidgetSrcdoc } from "./widget-srcdoc.ts";

const SNAPSHOT_SETTLE_MS = 1400;

export interface LiveFrameCoordinatorDeps {
  getRenderer: () => SurfaceRenderer | null;
  updateWidgetRuntime: (commit: WidgetRuntimeCommit) => boolean;
  onWidgetMessage?: ((nodeId: string, raw: unknown) => boolean) | undefined;
  onStatusChange: (statuses: ReadonlyMap<string, LiveAppFrameStatus>) => void;
  onCommitUi: () => void;
}

export interface LiveFrameCoordinator {
  syncWidgets(widgets: readonly VisibleWidget[], activeId: string | null, tabActive: boolean): void;
  captureNow(nodeId: string): Promise<string | null>;
  dispose(): void;
}

function buildLiveAppSpec(w: VisibleWidget, activeId: string | null): LiveAppFrameSpec | null {
  const parsed = parseLiveFrameState(w.state_json);
  if (!parsed) return null;
  const z = Math.max(0.01, w.zoom);
  const width = Math.max(160, Math.min(1920, Math.round(parsed.viewport?.width ?? w.screen_width / z)));
  const height = Math.max(160, Math.min(1440, Math.round(parsed.viewport?.height ?? w.screen_height / z)));
  return { frameId: w.node_id, url: parsed.url, width, height, active: activeId === w.node_id };
}

function buildLiveHtmlWidgetSpec(w: VisibleWidget, activeId: string | null, isDark: boolean): LiveAppFrameSpec | null {
  if (w.error_message || !w.html?.trim()) return null;
  const z = Math.max(0.01, w.zoom);
  const width = Math.max(120, Math.min(1920, Math.round(w.screen_width / z)));
  const height = Math.max(80, Math.min(1440, Math.round(w.screen_height / z)));
  const htmlHash = `${isDark ? "d" : "l"}:${hashString64(w.html)}`;
  const html = buildWidgetSrcdoc({
    html: w.html,
    stateJson: w.state_json,
    widgetId: w.node_id,
    title: w.title ?? w.bundle_id,
    isDark,
  });
  return {
    frameId: w.node_id,
    url: LIVE_WIDGET_SANDBOX_URL,
    width,
    height,
    active: activeId === w.node_id,
    html,
    htmlHash,
    stateJson: w.state_json,
  };
}

function buildLiveSpecs(
  widgets: readonly VisibleWidget[],
  activeId: string | null,
  tabActive: boolean,
): { specs: LiveAppFrameSpec[]; ids: Set<string> } {
  const specs: LiveAppFrameSpec[] = [];
  const ids = new Set<string>();
  if (!tabActive) return { specs, ids };
  const isDark = isHostDarkTheme();
  for (const w of widgets) {
    const spec = isLiveAppFrameWidget(w) ? buildLiveAppSpec(w, activeId) : buildLiveHtmlWidgetSpec(w, activeId, isDark);
    if (!spec) continue;
    specs.push(spec);
    ids.add(w.node_id);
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
    .map(
      (s) =>
        `${s.frameId}|${s.url}|${s.htmlHash ?? ""}|${s.stateJson ?? ""}|${s.width}x${s.height}|${s.active ? 1 : 0}`,
    )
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
  let lastSpecSig = "";
  let disposed = false;

  const schedule = (frameId: string): void =>
    scheduleFrameAutoSnapshot(settleTimers, bridge, deps, { frameId, isDisposed: () => disposed });

  const unsubPaint = bridge?.onFramePaint((frame) => {
    if (disposed) return;
    deps.getRenderer()?.uploadLiveFrame?.(frame);
    schedule(frame.frameId);
  });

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

  const unsubWidgetMsg = bridge?.onWidgetMessage?.((msg) => {
    if (disposed) return;
    deps.onWidgetMessage?.(msg.frameId, msg.payload);
  });

  return {
    syncWidgets(widgets, activeId, tabActive) {
      if (!bridge || disposed) return;
      const { specs, ids } = buildLiveSpecs(widgets, activeId, tabActive);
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
      unsubPaint?.();
      unsubStatus?.();
      unsubWidgetMsg?.();
      bridge?.disposeAll();
    },
  };
}
