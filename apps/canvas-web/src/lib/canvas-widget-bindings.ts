import { buildWidgetActions } from "#lib/canvas-projection";
import { captureHtmlSnapshotDataUrl } from "#lib/gpu/html-snapshot-capture";
import type { SurfaceRenderer } from "#lib/gpu/types";
import type { LiveFrameCoordinator } from "#lib/live-frame-controller";
import type { CanvasBridge } from "#lib/wasm/bridge";
import { bindWidgetController, type WidgetLayerActions, type WidgetViewState } from "#lib/widget-session";

/** Bind widget session controller, raster capture, and live-frame sync for `CanvasApp`. */
export function createCanvasWidgetBindings(deps: {
  getBridge: () => CanvasBridge | null;
  getCanvasEl: () => HTMLCanvasElement | undefined;
  getRenderer: () => SurfaceRenderer | null;
  getLiveFrames: () => LiveFrameCoordinator | null;
  isActive: () => boolean;
  setWidgetView: (next: WidgetViewState) => void;
  onCommitUi: () => void;
}): {
  widgetCtrl: ReturnType<typeof bindWidgetController>;
  widgetActions: WidgetLayerActions;
  updateWidgetState: (id: string, json: string, sum?: string | null) => void;
} {
  const widgetCtrl = bindWidgetController({
    getBridge: deps.getBridge,
    getViewport: () => {
      const el = deps.getCanvasEl();
      return el ? { width: el.clientWidth, height: el.clientHeight } : null;
    },
    captureRasterSnapshot: (req) =>
      deps.getRenderer()?.supportsHtmlInCanvas ? captureHtmlSnapshotDataUrl(req) : Promise.resolve(null),
    onViewChange: (next) => {
      deps.setWidgetView(next);
      deps.getRenderer()?.setWidgetSources?.(next.htmlSources);
      deps.getLiveFrames()?.syncWidgets(next.widgets, next.active?.node_id ?? null, deps.isActive());
    },
    onCommitUi: deps.onCommitUi,
  });
  return {
    widgetCtrl,
    widgetActions: buildWidgetActions(widgetCtrl),
    updateWidgetState: (id, json, sum) => {
      if (deps.getBridge()?.updateWidgetState(id, json, sum ?? null)) deps.onCommitUi();
    },
  };
}
