import { buildWidgetActions } from "#lib/canvas-projection";
import { captureHtmlSnapshotDataUrl } from "#lib/gpu/html-snapshot-capture";
import type { SurfaceRenderer } from "#lib/gpu/types";
import { getCanvasHostConfig } from "#lib/host-config";
import type { LiveFrameCoordinator } from "#lib/live-frame-controller";
import { isLiveAppFrameWidget } from "#lib/live-frames";
import type { CanvasBridge } from "#lib/wasm/bridge";
import type { VisibleWidget } from "#lib/wasm/widget-types";
import {
  bindWidgetController,
  EMPTY_WIDGET_VIEW,
  type WidgetLayerActions,
  type WidgetViewState,
} from "#lib/widget-session";

const HANDLE_MARGIN_PX = 14;
const TAP_SLOP_PX = 4;

function isInsideWidgetInterior(w: VisibleWidget, sx: number, sy: number): boolean {
  const m = w.screen_width > 48 && w.screen_height > 48 ? HANDLE_MARGIN_PX : 0;
  return (
    sx >= w.screen_x + m &&
    sx <= w.screen_x + w.screen_width - m &&
    sy >= w.screen_y + m &&
    sy <= w.screen_y + w.screen_height - m
  );
}

function isPlainPrimaryPointer(e: PointerEvent): boolean {
  return e.button === 0 && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;
}

function findHitRestingWidget(
  widgets: readonly VisibleWidget[],
  sx: number,
  sy: number,
  onlyNodeId?: string,
): VisibleWidget | null {
  for (let i = widgets.length - 1; i >= 0; i--) {
    const w = widgets[i];
    if (!w || (onlyNodeId && w.node_id !== onlyNodeId)) continue;
    if (isInsideWidgetInterior(w, sx, sy)) return w;
  }
  return null;
}

function forwardDirectClickToLiveWidget(w: VisibleWidget, sx: number, sy: number): void {
  const liveFrames = getCanvasHostConfig().liveFrames;
  if (!liveFrames || isLiveAppFrameWidget(w) || w.screen_width <= 0 || w.screen_height <= 0) return;
  const z = Math.max(0.01, w.zoom);
  const x = Math.round(((sx - w.screen_x) / w.screen_width) * (w.screen_width / z));
  const y = Math.round(((sy - w.screen_y) / w.screen_height) * (w.screen_height / z));
  liveFrames.sendInput(w.node_id, { type: "mouseMove", x, y, button: "left", clickCount: 1 });
  liveFrames.sendInput(w.node_id, { type: "mouseDown", x, y, button: "left", clickCount: 1 });
  liveFrames.sendInput(w.node_id, { type: "mouseUp", x, y, button: "left", clickCount: 1 });
}

function createSelectedWidgetTapActivator(opts: {
  getCanvasEl: () => HTMLCanvasElement | undefined;
  isSelectReady: () => boolean;
  getSelectedIds: () => readonly string[];
  getWidgetView: () => WidgetViewState;
  onActivate: (sx: number, sy: number) => boolean;
}) {
  let pending: { pointerId: number; sx: number; sy: number; widget: VisibleWidget; direct: boolean } | null = null;
  const toCanvasPoint = (e: PointerEvent): { sx: number; sy: number } | null => {
    const r = opts.getCanvasEl()?.getBoundingClientRect();
    return r ? { sx: e.clientX - r.left, sy: e.clientY - r.top } : null;
  };
  return {
    onpointerdown(e: PointerEvent): void {
      pending = null;
      if (!opts.isSelectReady() || !isPlainPrimaryPointer(e)) return;
      const view = opts.getWidgetView();
      if (view.active !== null) return;
      const pt = toCanvasPoint(e);
      if (!pt) return;
      const hasLive = getCanvasHostConfig().liveFrames !== null;
      const selected = opts.getSelectedIds();
      const onlyId = hasLive ? undefined : selected.length === 1 ? selected[0] : "__none__";
      const widget = findHitRestingWidget(view.widgets, pt.sx, pt.sy, onlyId);
      if (widget && !widget.error_message) {
        pending = { pointerId: e.pointerId, sx: pt.sx, sy: pt.sy, widget, direct: hasLive };
      }
    },
    onpointerup(e: PointerEvent): void {
      const tap = pending;
      pending = null;
      if (!tap || tap.pointerId !== e.pointerId) return;
      const pt = toCanvasPoint(e);
      if (!pt || Math.hypot(pt.sx - tap.sx, pt.sy - tap.sy) >= TAP_SLOP_PX) return;
      if (opts.onActivate(pt.sx, pt.sy) && tap.direct) {
        forwardDirectClickToLiveWidget(tap.widget, pt.sx, pt.sy);
      }
    },
    onpointercancel(): void {
      pending = null;
    },
  };
}

/** Bind widget session controller, raster capture, tap activation, and live-frame sync for `CanvasApp`. */
export function createCanvasWidgetBindings(deps: {
  getBridge: () => CanvasBridge | null;
  getCanvasEl: () => HTMLCanvasElement | undefined;
  getRenderer: () => SurfaceRenderer | null;
  getLiveFrames: () => LiveFrameCoordinator | null;
  isActive: () => boolean;
  isSelectReady: () => boolean;
  getSelectedIds: () => readonly string[];
  setWidgetView: (next: WidgetViewState) => void;
  onCommitUi: () => void;
}): {
  widgetCtrl: ReturnType<typeof bindWidgetController>;
  widgetActions: WidgetLayerActions;
  widgetTap: ReturnType<typeof createSelectedWidgetTapActivator>;
  updateWidgetState: (id: string, json: string, sum?: string | null) => void;
} {
  let latestView: WidgetViewState = EMPTY_WIDGET_VIEW;
  const widgetCtrl = bindWidgetController({
    getBridge: deps.getBridge,
    getViewport: () => {
      const el = deps.getCanvasEl();
      return el ? { width: el.clientWidth, height: el.clientHeight } : null;
    },
    captureRasterSnapshot: (req) =>
      getCanvasHostConfig().liveFrames === null && deps.getRenderer()?.supportsHtmlInCanvas
        ? captureHtmlSnapshotDataUrl(req)
        : Promise.resolve(null),
    onViewChange: (next) => {
      latestView = next;
      deps.setWidgetView(next);
      deps.getRenderer()?.setWidgetSources?.(next.htmlSources);
      deps.getLiveFrames()?.syncWidgets(next.widgets, next.active?.node_id ?? null, deps.isActive());
    },
    onCommitUi: deps.onCommitUi,
  });
  const widgetTap = createSelectedWidgetTapActivator({
    getCanvasEl: deps.getCanvasEl,
    isSelectReady: deps.isSelectReady,
    getSelectedIds: deps.getSelectedIds,
    getWidgetView: () => latestView,
    onActivate: (sx, sy) => widgetCtrl.activateAt(sx, sy),
  });
  return {
    widgetCtrl,
    widgetActions: buildWidgetActions(widgetCtrl),
    widgetTap,
    updateWidgetState: (id, json, sum) => {
      if (deps.getBridge()?.updateWidgetState(id, json, sum ?? null)) deps.onCommitUi();
    },
  };
}
