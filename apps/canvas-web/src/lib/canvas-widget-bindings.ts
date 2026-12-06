import { CanvasGestureArbiter } from "#lib/canvas-gesture-arbiter";
import { resolveViewportDims } from "#lib/canvas-perf";
import { buildWidgetActions } from "#lib/canvas-projection";
import { captureHtmlSnapshotDataUrl } from "#lib/gpu/html-snapshot-capture";
import type { DrawableActivityTier } from "#lib/gpu/live-drawable-scheduler";
import type { LiveDrawableUvRect } from "#lib/gpu/live-drawable-slice";
import type { SurfaceRenderer } from "#lib/gpu/types";
import type { LiveFrameCoordinator } from "#lib/live-frame-controller";
import { type CanvasBridge, canvasCall, canvasCallVoid } from "#lib/wasm/bridge";
import type { VisibleWidget } from "#lib/wasm/widget-types";
import {
  createWidgetController,
  EMPTY_WIDGET_VIEW,
  type WidgetController,
  type WidgetLayerActions,
  type WidgetViewState,
} from "#lib/widget-session";
import {
  createWidgetHoverBridge,
  projectWidgetPointToCanvas,
  scheduleBrowserIdleCapture,
  type WidgetWheelPayload,
} from "#lib/widget-live-budget";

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

function findTapTargetWidget(
  widgets: readonly VisibleWidget[],
  selectedIds: readonly string[],
  sx: number,
  sy: number,
): VisibleWidget | undefined {
  const selectedId = selectedIds.length === 1 ? selectedIds[0] : null;
  return widgets.find(
    (w) => (Boolean(w.error_message) || w.node_id === selectedId) && isInsideWidgetInterior(w, sx, sy),
  );
}

function blurActiveWidgetElement(exceptNodeId?: string): void {
  if (typeof document === "undefined") return;
  const activeEl = document.activeElement;
  if (!(activeEl instanceof HTMLElement)) return;
  const widgetId =
    activeEl.getAttribute("data-widget-sandbox") ??
    activeEl.closest("[data-widget-drawable]")?.getAttribute("data-widget-drawable") ??
    null;
  if (widgetId && widgetId !== exceptNodeId) activeEl.blur();
}

function createSelectedWidgetTapActivator(opts: {
  getCanvasEl: () => HTMLCanvasElement | undefined;
  isSelectReady: () => boolean;
  getSelectedIds: () => readonly string[];
  getWidgetView: () => WidgetViewState;
  onActivate: (sx: number, sy: number) => boolean;
  arbiter: CanvasGestureArbiter;
}) {
  let pending: { pointerId: number; sx: number; sy: number } | null = null;
  const toCanvasPoint = (e: PointerEvent): { sx: number; sy: number } | null => {
    const r = opts.getCanvasEl()?.getBoundingClientRect();
    return r ? { sx: e.clientX - r.left, sy: e.clientY - r.top } : null;
  };
  return {
    onpointerdown(e: PointerEvent): void {
      pending = null;
      blurActiveWidgetElement();
      opts.arbiter.beginCanvasPointer(e.pointerId);
      if (!opts.isSelectReady() || !isPlainPrimaryPointer(e)) return;
      const view = opts.getWidgetView();
      const pt = view.active === null ? toCanvasPoint(e) : null;
      if (pt && findTapTargetWidget(view.widgets, opts.getSelectedIds(), pt.sx, pt.sy)) {
        pending = { pointerId: e.pointerId, sx: pt.sx, sy: pt.sy };
      }
    },
    onpointerup(e: PointerEvent): void {
      opts.arbiter.endCanvasPointer(e.pointerId);
      const tap = pending;
      pending = null;
      if (tap?.pointerId !== e.pointerId) return;
      const pt = toCanvasPoint(e);
      if (pt && Math.hypot(pt.sx - tap.sx, pt.sy - tap.sy) < TAP_SLOP_PX) opts.onActivate(pt.sx, pt.sy);
    },
    onpointercancel(): void {
      opts.arbiter.cancelCanvasPointers();
      pending = null;
    },
    onlostpointercapture(e: PointerEvent): void {
      opts.arbiter.endCanvasPointer(e.pointerId);
    },
  };
}

export interface CanvasWidgetBindingDeps {
  getBridge: () => CanvasBridge | null;
  getCanvasEl: () => HTMLCanvasElement | undefined;
  getViewportSize?: (() => { width: number; height: number } | undefined) | undefined;
  getRenderer: () => SurfaceRenderer | null;
  getLiveFrames: () => LiveFrameCoordinator | null;
  isActive: () => boolean;
  isReadOnly: () => boolean;
  isApple: () => boolean;
  isSelectReady: () => boolean;
  isCaptureBusy?: (() => boolean) | undefined;
  isCameraMoving?: (() => boolean) | undefined;
  getSelectedIds: () => readonly string[];
  setWidgetView: (next: WidgetViewState) => void;
  onCanvasPointerActive?: ((active: boolean) => void) | undefined;
  onOverlayChanged: () => void;
  onCommitUi: () => void;
}

export interface LiveHtmlInCanvasHost {
  getCanvasEl: () => HTMLCanvasElement | undefined;
  registerElement: (nodeId: string, element: HTMLElement, opts?: { waitForReady?: boolean }) => void;
  setElementReady?: (nodeId: string, ready: boolean) => void;
  unregisterElement: (nodeId: string, element: HTMLElement) => void;
  setElementTier: (nodeId: string, tier: DrawableActivityTier) => void;
  notifySliceChanged: (nodeId: string, uvRect: LiveDrawableUvRect) => void;
  notifyRepaint: (nodeId: string) => void;
  notifyInteracted: (nodeId: string) => void;
  notifyHoverPoint?: (canvasX: number, canvasY: number) => void;
  notifyHoverClient?: (clientX: number, clientY: number) => void;
  notifyHoverLeave?: (relatedTarget: EventTarget | null) => void;
  setPaused: (nodeId: string, paused: boolean) => void;
  togglePaused: (nodeId: string) => void;
}

export interface CanvasWidgetBindings {
  widgetCtrl: WidgetController;
  widgetActions: WidgetLayerActions;
  widgetTap: ReturnType<typeof createSelectedWidgetTapActivator>;
  onWidgetWheel: (widget: VisibleWidget, payload: WidgetWheelPayload) => void;
  liveCanvasHost: LiveHtmlInCanvasHost;
  attachGestureRoot: (el: HTMLElement | null) => void;
  resetGestures: () => void;
  setOverlayCanvas: (el: HTMLCanvasElement | null) => void;
  syncOverlayCanvas: (renderer: SurfaceRenderer | null) => void;
  updateWidgetState: (id: string, json: string, sum?: string | null) => void;
  resizeWidgetNode: (id: string, width: number, height: number) => void;
  readWidgetHtml: (id: string) => string | null;
}

function createCanvasOriginReader(getCanvasEl: () => HTMLCanvasElement | undefined) {
  let cachedEl: HTMLCanvasElement | undefined;
  let cachedOrigin: { left: number; top: number } | null = null;
  let obs: ResizeObserver | null = null;
  const invalidate = (): void => {
    cachedOrigin = null;
  };
  return (): { left: number; top: number } | null => {
    const el = getCanvasEl();
    if (!el) return null;
    if (el !== cachedEl) {
      obs?.disconnect();
      cachedEl = el;
      cachedOrigin = null;
      obs = typeof ResizeObserver !== "undefined" ? new ResizeObserver(invalidate) : null;
      obs?.observe(el);
    }
    if (!cachedOrigin) {
      const r = el.getBoundingClientRect();
      cachedOrigin = { left: r.left, top: r.top };
    }
    return cachedOrigin;
  };
}

function forwardWidgetWheel(
  canvasEl: HTMLCanvasElement | undefined,
  origin: { left: number; top: number } | null,
  widget: VisibleWidget,
  wheel: WidgetWheelPayload,
): void {
  if (!canvasEl || !origin || typeof WheelEvent === "undefined") return;
  const pt = projectWidgetPointToCanvas(widget, wheel.x, wheel.y);
  canvasEl.dispatchEvent(
    new WheelEvent("wheel", {
      clientX: origin.left + pt.x,
      clientY: origin.top + pt.y,
      deltaX: wheel.dx,
      deltaY: wheel.dy,
      deltaMode: wheel.mode,
      ctrlKey: wheel.ctrl,
      metaKey: wheel.meta,
      shiftKey: wheel.shift,
      bubbles: false,
      cancelable: true,
    }),
  );
}

function buildBoundWidgetController(
  deps: CanvasWidgetBindingDeps,
  onViewChange: (next: WidgetViewState) => void,
): WidgetController {
  return createWidgetController({
    readVisibleWidgets: () => {
      const b = deps.getBridge();
      const el = deps.getCanvasEl();
      if (!b || !el) return [];
      const { w, h } = resolveViewportDims(el, deps.getViewportSize?.());
      return b.readVisibleWidgets(w, h);
    },
    readActiveWidgetSession: () => deps.getBridge()?.readActiveWidgetSession() ?? null,
    readWidgetHtml: (id) => deps.getBridge()?.readWidgetHtml(id) ?? null,
    beginWidgetInteraction: (id) => deps.getBridge()?.beginWidgetInteraction(id) ?? null,
    beginWidgetInteractionAt: (sx, sy) => deps.getBridge()?.beginWidgetInteractionAt(sx, sy) ?? null,
    endWidgetInteraction: () => {
      const b = deps.getBridge();
      if (b) canvasCallVoid(b.canvas, "end_widget_interaction");
    },
    updateWidgetState: (id, json, summary) => {
      const b = deps.getBridge();
      return b
        ? canvasCall<boolean>(
            b.canvas,
            "update_widget_state",
            { node_id: id, state_json: json, summary: summary ?? null },
            false,
          )
        : false;
    },
    updateWidgetRuntime: (commit) => deps.getBridge()?.updateWidgetRuntime(commit) ?? false,
    isReadOnly: () => deps.isReadOnly() || !deps.isActive(),
    captureLiveSnapshot: (nodeId) => deps.getRenderer()?.captureLiveWidgetSnapshot?.(nodeId) ?? null,
    captureRasterSnapshot: (req) =>
      deps.getRenderer()?.supportsHtmlInCanvas
        ? captureHtmlSnapshotDataUrl({ ...req, shouldAbort: deps.isCaptureBusy })
        : Promise.resolve(null),
    isCaptureBusy: deps.isCaptureBusy,
    scheduleCaptureIdle: scheduleBrowserIdleCapture,
    onWidgetsUpdated: onViewChange,
    onCommitUi: deps.onCommitUi,
  });
}

function buildLiveCanvasHost(
  deps: CanvasWidgetBindingDeps,
  onInteracted: (nodeId: string) => void,
  readOrigin: () => { left: number; top: number } | null,
): LiveHtmlInCanvasHost {
  const hoverBridge = createWidgetHoverBridge({
    getCanvasEl: deps.getCanvasEl,
    readOrigin,
    canHover: () => deps.isSelectReady() && !deps.isCaptureBusy?.(),
    forwardHover: (sx, sy) => {
      const bridge = deps.getBridge();
      if (!bridge) return false;
      bridge.canvas.pointerHoverUnified(sx, sy, 0);
      return bridge.canvas.needsRedraw();
    },
    clearHover: () => {
      const bridge = deps.getBridge();
      if (!bridge) return false;
      bridge.canvas.clearHover();
      return bridge.canvas.needsRedraw();
    },
    onRedrawNeeded: deps.onOverlayChanged,
  });
  return {
    getCanvasEl: deps.getCanvasEl,
    registerElement: (nodeId, element, opts) => deps.getRenderer()?.registerLiveWidgetElement?.(nodeId, element, opts),
    setElementReady: (nodeId, ready) => deps.getRenderer()?.setLiveWidgetReady?.(nodeId, ready),
    unregisterElement: (nodeId, element) => deps.getRenderer()?.unregisterLiveWidgetElement?.(nodeId, element),
    setElementTier: (nodeId, tier) => deps.getRenderer()?.setLiveWidgetTier?.(nodeId, tier),
    notifySliceChanged: (nodeId, uvRect) => deps.getRenderer()?.setLiveWidgetSlice?.(nodeId, uvRect),
    notifyRepaint: (nodeId) => deps.getRenderer()?.notifyLiveWidgetRepaint?.(nodeId),
    notifyInteracted: onInteracted,
    ...hoverBridge,
    setPaused: (nodeId, paused) => {
      const b = deps.getBridge();
      if (b && canvasCall<boolean>(b.canvas, "set_widget_paused", { node_id: nodeId, paused }, false)) {
        deps.onOverlayChanged();
      }
    },
    togglePaused: (nodeId) => {
      const b = deps.getBridge();
      if (b) canvasCallVoid(b.canvas, "toggle_widget_paused", { node_id: nodeId });
      deps.onOverlayChanged();
    },
  };
}

function createWidgetInteractionHandler(
  deps: CanvasWidgetBindingDeps,
  getLatestView: () => WidgetViewState,
  widgetCtrl: WidgetController,
): (nodeId: string) => void {
  return (nodeId) => {
    blurActiveWidgetElement(nodeId);
    const active = getLatestView().active;
    if (active !== null && active.node_id !== nodeId) widgetCtrl.deactivate();
    if (!deps.getSelectedIds().some((id) => id !== nodeId)) return;
    const bridge = deps.getBridge();
    const el = deps.getCanvasEl();
    if (!bridge || !el) return;
    bridge.runActionWithSource("edit.clear_selection", "canvas", el.clientWidth, el.clientHeight);
    deps.onOverlayChanged();
  };
}

/** Bind widget session controller, raster capture, tap activation, and live-frame sync for `CanvasApp`. */
export function createCanvasWidgetBindings(deps: CanvasWidgetBindingDeps): CanvasWidgetBindings {
  let latestView: WidgetViewState = EMPTY_WIDGET_VIEW;
  let overlayCanvas: HTMLCanvasElement | null = null;
  const readOrigin = createCanvasOriginReader(deps.getCanvasEl);
  const widgetCtrl = buildBoundWidgetController(deps, (next) => {
    latestView = next;
    deps.setWidgetView(next);
    deps
      .getLiveFrames()
      ?.syncWidgets(next.widgets, next.active?.node_id ?? null, deps.isActive(), deps.isCameraMoving?.() ?? false);
  });
  const handleWidgetInteracted = createWidgetInteractionHandler(deps, () => latestView, widgetCtrl);
  const arbiter = new CanvasGestureArbiter({ onActiveChange: deps.onCanvasPointerActive });
  const widgetTap = createSelectedWidgetTapActivator({
    getCanvasEl: deps.getCanvasEl,
    isSelectReady: deps.isSelectReady,
    getSelectedIds: deps.getSelectedIds,
    getWidgetView: () => latestView,
    onActivate: (sx, sy) => widgetCtrl.activateAt(sx, sy),
    arbiter,
  });
  return {
    widgetCtrl,
    widgetActions: buildWidgetActions(widgetCtrl),
    widgetTap,
    onWidgetWheel: (widget, wheel) => forwardWidgetWheel(deps.getCanvasEl(), readOrigin(), widget, wheel),
    liveCanvasHost: buildLiveCanvasHost(deps, handleWidgetInteracted, readOrigin),
    attachGestureRoot: (el) => arbiter.attachRoot(el),
    resetGestures: () => arbiter.reset(),
    setOverlayCanvas: (el) => {
      overlayCanvas = el;
      deps.getRenderer()?.setOverlayCanvas?.(el);
    },
    syncOverlayCanvas: (r) => r?.setOverlayCanvas?.(overlayCanvas),
    updateWidgetState: (id, json, sum) => {
      const b = deps.getBridge();
      if (
        b &&
        canvasCall<boolean>(
          b.canvas,
          "update_widget_state",
          { node_id: id, state_json: json, summary: sum ?? null },
          false,
        )
      ) {
        deps.onCommitUi();
      }
    },
    resizeWidgetNode: (id, width, height) => {
      const b = deps.getBridge();
      if (b && canvasCall<boolean>(b.canvas, "resize_node", { node_id: id, width, height }, false)) deps.onCommitUi();
    },
    readWidgetHtml: (id) => deps.getBridge()?.readWidgetHtml(id) ?? null,
  };
}
