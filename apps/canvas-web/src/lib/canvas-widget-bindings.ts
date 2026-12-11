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

export interface WidgetBindingSession {
  readonly bridge: CanvasBridge | null;
  readonly canvasEl: HTMLCanvasElement | undefined;
  readonly viewportSize: { width: number; height: number } | undefined;
  readonly renderer: SurfaceRenderer | null;
  readonly liveFrameCoord: LiveFrameCoordinator | null;
  readonly active: boolean;
  readonly bootSession: { readonly readOnly: boolean };
  readonly toolMode: string;
  readonly cameraMoving: boolean;
  readonly canvasPointerDown: boolean;
  readonly isDrawingInk: boolean;
  readonly view: { readonly selectionOverlay: { readonly selected_ids: readonly string[] } };
  widgetView: WidgetViewState;
  readonly onCanvasPointerActive: (down: boolean) => void;
  readonly refreshAndDirty: () => void;
  readonly commitAndDirty: () => void;
}

function isSelectReady(s: WidgetBindingSession): boolean {
  return !s.bootSession.readOnly && s.toolMode === "select";
}

function isCaptureBusy(s: WidgetBindingSession): boolean {
  return s.cameraMoving || s.canvasPointerDown || s.isDrawingInk;
}

function createSelectedWidgetTapActivator(
  s: WidgetBindingSession,
  getWidgetView: () => WidgetViewState,
  onActivate: (sx: number, sy: number) => boolean,
  arbiter: CanvasGestureArbiter,
) {
  let pending: { pointerId: number; sx: number; sy: number } | null = null;
  const toCanvasPoint = (e: PointerEvent): { sx: number; sy: number } | null => {
    const r = s.canvasEl?.getBoundingClientRect();
    return r ? { sx: e.clientX - r.left, sy: e.clientY - r.top } : null;
  };
  return {
    onpointerdown(e: PointerEvent): void {
      pending = null;
      blurActiveWidgetElement();
      arbiter.beginCanvasPointer(e.pointerId);
      if (!isSelectReady(s) || !isPlainPrimaryPointer(e)) return;
      const view = getWidgetView();
      const pt = view.active === null ? toCanvasPoint(e) : null;
      if (pt && findTapTargetWidget(view.widgets, s.view.selectionOverlay.selected_ids, pt.sx, pt.sy)) {
        pending = { pointerId: e.pointerId, sx: pt.sx, sy: pt.sy };
      }
    },
    onpointerup(e: PointerEvent): void {
      arbiter.endCanvasPointer(e.pointerId);
      const tap = pending;
      pending = null;
      if (tap?.pointerId !== e.pointerId) return;
      const pt = toCanvasPoint(e);
      if (pt && Math.hypot(pt.sx - tap.sx, pt.sy - tap.sy) < TAP_SLOP_PX) onActivate(pt.sx, pt.sy);
    },
    onpointercancel(): void {
      arbiter.cancelCanvasPointers();
      pending = null;
    },
    onlostpointercapture(e: PointerEvent): void {
      arbiter.endCanvasPointer(e.pointerId);
    },
  };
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
  s: WidgetBindingSession,
  onViewChange: (next: WidgetViewState) => void,
): WidgetController {
  return createWidgetController({
    readVisibleWidgets: () => {
      if (!s.bridge || !s.canvasEl) return [];
      const { w, h } = resolveViewportDims(s.canvasEl, s.viewportSize);
      return s.bridge.readVisibleWidgets(w, h);
    },
    readActiveWidgetSession: () => s.bridge?.readActiveWidgetSession() ?? null,
    readWidgetHtml: (id) => s.bridge?.readWidgetHtml(id) ?? null,
    beginWidgetInteraction: (id) => s.bridge?.beginWidgetInteraction(id) ?? null,
    beginWidgetInteractionAt: (sx, sy) => s.bridge?.beginWidgetInteractionAt(sx, sy) ?? null,
    endWidgetInteraction: () => {
      if (s.bridge) canvasCallVoid(s.bridge.canvas, "end_widget_interaction");
    },
    updateWidgetState: (id, json, summary) =>
      s.bridge
        ? canvasCall<boolean>(
            s.bridge.canvas,
            "update_widget_state",
            { node_id: id, state_json: json, summary: summary ?? null },
            false,
          )
        : false,
    updateWidgetRuntime: (commit) => s.bridge?.updateWidgetRuntime(commit) ?? false,
    isReadOnly: () => s.bootSession.readOnly || !s.active,
    captureLiveSnapshot: (nodeId) => s.renderer?.captureLiveWidgetSnapshot?.(nodeId) ?? null,
    captureRasterSnapshot: (req) =>
      s.renderer?.supportsHtmlInCanvas
        ? captureHtmlSnapshotDataUrl({ ...req, shouldAbort: () => isCaptureBusy(s) })
        : Promise.resolve(null),
    isCaptureBusy: () => isCaptureBusy(s),
    scheduleCaptureIdle: scheduleBrowserIdleCapture,
    onWidgetsUpdated: onViewChange,
    onCommitUi: s.commitAndDirty,
  });
}

function buildLiveCanvasHost(
  s: WidgetBindingSession,
  onInteracted: (nodeId: string) => void,
  readOrigin: () => { left: number; top: number } | null,
): LiveHtmlInCanvasHost {
  const hoverBridge = createWidgetHoverBridge({
    getCanvasEl: () => s.canvasEl,
    readOrigin,
    canHover: () => isSelectReady(s) && !isCaptureBusy(s),
    forwardHover: (sx, sy) => {
      if (!s.bridge) return false;
      s.bridge.canvas.pointerHoverUnified(sx, sy, 0);
      return s.bridge.canvas.needsRedraw();
    },
    clearHover: () => {
      if (!s.bridge) return false;
      s.bridge.canvas.clearHover();
      return s.bridge.canvas.needsRedraw();
    },
    onRedrawNeeded: s.refreshAndDirty,
  });
  return {
    getCanvasEl: () => s.canvasEl,
    registerElement: (nodeId, element, opts) => s.renderer?.registerLiveWidgetElement?.(nodeId, element, opts),
    setElementReady: (nodeId, ready) => s.renderer?.setLiveWidgetReady?.(nodeId, ready),
    unregisterElement: (nodeId, element) => s.renderer?.unregisterLiveWidgetElement?.(nodeId, element),
    setElementTier: (nodeId, tier) => s.renderer?.setLiveWidgetTier?.(nodeId, tier),
    notifySliceChanged: (nodeId, uvRect) => s.renderer?.setLiveWidgetSlice?.(nodeId, uvRect),
    notifyRepaint: (nodeId) => s.renderer?.notifyLiveWidgetRepaint?.(nodeId),
    notifyInteracted: onInteracted,
    ...hoverBridge,
    setPaused: (nodeId, paused) => {
      if (s.bridge && canvasCall<boolean>(s.bridge.canvas, "set_widget_paused", { node_id: nodeId, paused }, false)) {
        s.refreshAndDirty();
      }
    },
    togglePaused: (nodeId) => {
      if (s.bridge) canvasCallVoid(s.bridge.canvas, "toggle_widget_paused", { node_id: nodeId });
      s.refreshAndDirty();
    },
  };
}

/** Bind widget session controller, raster capture, tap activation, and live-frame sync for `CanvasApp`. */
export function createCanvasWidgetBindings(s: WidgetBindingSession): CanvasWidgetBindings {
  let latestView: WidgetViewState = EMPTY_WIDGET_VIEW;
  let overlayCanvas: HTMLCanvasElement | null = null;
  const readOrigin = createCanvasOriginReader(() => s.canvasEl);
  const widgetCtrl = buildBoundWidgetController(s, (next) => {
    latestView = next;
    s.widgetView = next;
    s.liveFrameCoord?.syncWidgets(next.widgets, next.active?.node_id ?? null, s.active, s.cameraMoving);
  });
  const handleWidgetInteracted = (nodeId: string): void => {
    blurActiveWidgetElement(nodeId);
    if (latestView.active !== null && latestView.active.node_id !== nodeId) widgetCtrl.deactivate();
    if (!s.view.selectionOverlay.selected_ids.some((id) => id !== nodeId) || !s.bridge || !s.canvasEl) return;
    s.bridge.runActionWithSource("edit.clear_selection", "canvas", s.canvasEl.clientWidth, s.canvasEl.clientHeight);
    s.refreshAndDirty();
  };
  const arbiter = new CanvasGestureArbiter({ onActiveChange: s.onCanvasPointerActive });
  const widgetTap = createSelectedWidgetTapActivator(
    s,
    () => latestView,
    (sx, sy) => widgetCtrl.activateAt(sx, sy),
    arbiter,
  );
  return {
    widgetCtrl,
    widgetActions: buildWidgetActions(widgetCtrl),
    widgetTap,
    onWidgetWheel: (widget, wheel) => forwardWidgetWheel(s.canvasEl, readOrigin(), widget, wheel),
    liveCanvasHost: buildLiveCanvasHost(s, handleWidgetInteracted, readOrigin),
    attachGestureRoot: (el) => arbiter.attachRoot(el),
    resetGestures: () => arbiter.reset(),
    setOverlayCanvas: (el) => {
      overlayCanvas = el;
      s.renderer?.setOverlayCanvas?.(el);
    },
    syncOverlayCanvas: (r) => r?.setOverlayCanvas?.(overlayCanvas),
    updateWidgetState: (id, json, sum) => {
      if (
        s.bridge &&
        canvasCall<boolean>(
          s.bridge.canvas,
          "update_widget_state",
          { node_id: id, state_json: json, summary: sum ?? null },
          false,
        )
      ) {
        s.commitAndDirty();
      }
    },
    resizeWidgetNode: (id, width, height) => {
      if (s.bridge && canvasCall<boolean>(s.bridge.canvas, "resize_node", { node_id: id, width, height }, false)) {
        s.commitAndDirty();
      }
    },
    readWidgetHtml: (id) => s.bridge?.readWidgetHtml(id) ?? null,
  };
}
