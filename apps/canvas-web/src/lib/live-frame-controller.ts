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

const SNAPSHOT_SETTLE_MS = 1400;

export interface LiveFrameCoordinatorDeps {
  getRenderer: () => SurfaceRenderer | null;
  updateWidgetRuntime: (commit: WidgetRuntimeCommit) => boolean;
  onStatusChange: (statuses: ReadonlyMap<string, LiveAppFrameStatus>) => void;
  onCommitUi: () => void;
}

export interface LiveFrameCoordinator {
  syncWidgets(widgets: readonly VisibleWidget[], activeId: string | null, tabActive: boolean): void;
  captureNow(nodeId: string): Promise<string | null>;
  dispose(): void;
}

function buildLiveSpecs(
  widgets: readonly VisibleWidget[],
  activeId: string | null,
  tabActive: boolean,
): { specs: LiveAppFrameSpec[]; ids: Set<string> } {
  const specs: LiveAppFrameSpec[] = [];
  const ids = new Set<string>();
  if (!tabActive) return { specs, ids };
  for (const w of widgets) {
    if (!isLiveAppFrameWidget(w)) continue;
    const parsed = parseLiveFrameState(w.state_json);
    if (!parsed) continue;
    const z = Math.max(0.01, w.zoom);
    const width = Math.max(160, Math.min(1920, Math.round(parsed.viewport?.width ?? w.screen_width / z)));
    const height = Math.max(160, Math.min(1440, Math.round(parsed.viewport?.height ?? w.screen_height / z)));
    specs.push({ frameId: w.node_id, url: parsed.url, width, height, active: activeId === w.node_id });
    ids.add(w.node_id);
  }
  return { specs, ids };
}

/** Coordinates Electron offscreen `WebContents` live frames, WebGPU uploads, and durable auto-snapshots. */
export function createLiveFrameCoordinator(deps: LiveFrameCoordinatorDeps): LiveFrameCoordinator {
  const bridge: LiveAppFrameBridge | null = getCanvasHostConfig().liveFrames;
  const statuses = new Map<string, LiveAppFrameStatus>();
  const settleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let lastSpecSig = "";
  let disposed = false;

  const scheduleAutoSnapshot = (frameId: string): void => {
    if (!bridge || disposed) return;
    const prev = settleTimers.get(frameId);
    if (prev !== undefined) clearTimeout(prev);
    const timer = setTimeout(() => {
      settleTimers.delete(frameId);
      if (disposed) return;
      void bridge.captureSnapshot(frameId).then((dataUrl) => {
        if (disposed || !dataUrl) return;
        deps.updateWidgetRuntime({ nodeId: frameId, snapshotDataUrl: dataUrl });
        deps.onCommitUi();
      });
    }, SNAPSHOT_SETTLE_MS);
    settleTimers.set(frameId, timer);
  };

  const unsubPaint = bridge?.onFramePaint((frame) => {
    if (disposed) return;
    deps.getRenderer()?.uploadLiveFrame?.(frame);
    scheduleAutoSnapshot(frame.frameId);
  });

  const unsubStatus = bridge?.onFrameStatus((status) => {
    if (disposed) return;
    statuses.set(status.frameId, status);
    deps.onStatusChange(new Map(statuses));
    if (status.phase === "live") scheduleAutoSnapshot(status.frameId);
  });

  return {
    syncWidgets(widgets, activeId, tabActive) {
      if (!bridge || disposed) return;
      const { specs, ids } = buildLiveSpecs(widgets, activeId, tabActive);
      const sig = specs.map((s) => `${s.frameId}|${s.url}|${s.width}x${s.height}|${s.active ? 1 : 0}`).join(";");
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
      bridge?.disposeAll();
    },
  };
}
