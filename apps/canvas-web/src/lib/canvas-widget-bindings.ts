import { buildWidgetActions } from "#lib/canvas-projection";
import { captureHtmlSnapshotDataUrl } from "#lib/gpu/html-snapshot-capture";
import type { SurfaceRenderer } from "#lib/gpu/types";
import type { LiveFrameCoordinator } from "#lib/live-frame-controller";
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

function createSelectedWidgetTapActivator(opts: {
  getCanvasEl: () => HTMLCanvasElement | undefined;
  isSelectReady: () => boolean;
  getSelectedIds: () => readonly string[];
  getWidgetView: () => WidgetViewState;
  onActivate: (sx: number, sy: number) => boolean;
}) {
  let pending: { pointerId: number; sx: number; sy: number } | null = null;
  const toCanvasPoint = (e: PointerEvent): { sx: number; sy: number } | null => {
    const r = opts.getCanvasEl()?.getBoundingClientRect();
    return r ? { sx: e.clientX - r.left, sy: e.clientY - r.top } : null;
  };
  return {
    onpointerdown(e: PointerEvent): void {
      pending = null;
      if (!opts.isSelectReady() || !isPlainPrimaryPointer(e)) return;
      const selected = opts.getSelectedIds();
      const view = opts.getWidgetView();
      if (selected.length !== 1 || view.active !== null) return;
      const widget = view.widgets.find((w) => w.node_id === selected[0]);
      const pt = widget ? toCanvasPoint(e) : null;
      if (widget && pt && isInsideWidgetInterior(widget, pt.sx, pt.sy)) {
        pending = { pointerId: e.pointerId, sx: pt.sx, sy: pt.sy };
      }
    },
    onpointerup(e: PointerEvent): void {
      const tap = pending;
      pending = null;
      if (!tap || tap.pointerId !== e.pointerId) return;
      const pt = toCanvasPoint(e);
      if (pt && Math.hypot(pt.sx - tap.sx, pt.sy - tap.sy) < TAP_SLOP_PX) opts.onActivate(pt.sx, pt.sy);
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
  setOverlayCanvas: (el: HTMLCanvasElement | null) => void;
  syncOverlayCanvas: (renderer: SurfaceRenderer | null) => void;
  updateWidgetState: (id: string, json: string, sum?: string | null) => void;
} {
  let latestView: WidgetViewState = EMPTY_WIDGET_VIEW;
  let overlayCanvas: HTMLCanvasElement | null = null;
  const widgetCtrl = bindWidgetController({
    getBridge: deps.getBridge,
    getViewport: () => {
      const el = deps.getCanvasEl();
      return el ? { width: el.clientWidth, height: el.clientHeight } : null;
    },
    captureRasterSnapshot: (req) =>
      deps.getRenderer()?.supportsHtmlInCanvas ? captureHtmlSnapshotDataUrl(req) : Promise.resolve(null),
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
    setOverlayCanvas: (el) => {
      overlayCanvas = el;
      deps.getRenderer()?.setOverlayCanvas?.(el);
    },
    syncOverlayCanvas: (r) => r?.setOverlayCanvas?.(overlayCanvas),
    updateWidgetState: (id, json, sum) => {
      if (deps.getBridge()?.updateWidgetState(id, json, sum ?? null)) deps.onCommitUi();
    },
  };
}
