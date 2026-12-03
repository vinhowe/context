import { hasWidgetHtml, type VisibleWidget } from "./wasm/widget-types.ts";

/** Hard cap on simultaneously mounted live HTML widget iframes to bound RAM & compositor layers. */
export const LIVE_WIDGET_MAX_COUNT = 4;
/** Minimum canvas zoom at which resting HTML widgets mount live (matches Rust Z-split threshold). */
const LIVE_WIDGET_MIN_ZOOM = 0.45;
/** Lower hysteresis threshold below which already-live resting HTML widgets evict cleanly. */
const LIVE_WIDGET_EVICT_ZOOM = 0.38;
/** Minimum physical CSS dimensions for a resting HTML widget to mount live (matches Rust). */
const LIVE_WIDGET_MIN_SCREEN_W = 140;
const LIVE_WIDGET_MIN_SCREEN_H = 100;
const LIVE_WIDGET_EVICT_SCREEN_W = 115;
const LIVE_WIDGET_EVICT_SCREEN_H = 82;

export interface LiveWidgetReconcileOptions {
  readOnly: boolean;
  erroredIds: ReadonlySet<string>;
  /** When true (active pan/zoom/drag/ink), keep existing mounted widgets but defer mounting brand-new iframes until idle. */
  deferNewMounts?: boolean | undefined;
}

export interface LiveWidgetReconcileResult {
  liveIds: ReadonlySet<string>;
  evictedIds: string[];
  deferredNewcomers: boolean;
}

function meetsLiveLodThreshold(w: VisibleWidget, alreadyLive: boolean): boolean {
  const minZoom = alreadyLive ? LIVE_WIDGET_EVICT_ZOOM : LIVE_WIDGET_MIN_ZOOM;
  const minW = alreadyLive ? LIVE_WIDGET_EVICT_SCREEN_W : LIVE_WIDGET_MIN_SCREEN_W;
  const minH = alreadyLive ? LIVE_WIDGET_EVICT_SCREEN_H : LIVE_WIDGET_MIN_SCREEN_H;
  return w.zoom >= minZoom && w.screen_width >= minW && w.screen_height >= minH;
}

/** True when a visible widget qualifies for a live DOM iframe under the performance budget (with LOD hysteresis). */
export function isWidgetLiveEligible(
  w: VisibleWidget,
  readOnly: boolean,
  erroredIds: ReadonlySet<string>,
  alreadyLive = false,
): boolean {
  if (readOnly || w.bundle_id === "app.frame") return false;
  if (!hasWidgetHtml(w) || w.error_message || erroredIds.has(w.node_id)) return false;
  if (w.untrusted === true) return w.is_interacting;
  return w.is_interacting || meetsLiveLodThreshold(w, alreadyLive);
}

function widgetArea(w: VisibleWidget): number {
  return w.screen_width * w.screen_height;
}

function widgetPriority(w: VisibleWidget, activeId: string | null): number {
  if (w.node_id === activeId) return 2;
  return w.is_selected ? 1 : 0;
}

function collectEligible(
  widgets: readonly VisibleWidget[],
  currentLive: ReadonlySet<string>,
  opts: LiveWidgetReconcileOptions,
): Map<string, VisibleWidget> {
  const out = new Map<string, VisibleWidget>();
  for (const w of widgets) {
    if (isWidgetLiveEligible(w, opts.readOnly, opts.erroredIds, currentLive.has(w.node_id))) out.set(w.node_id, w);
  }
  return out;
}

function sortNewcomers(
  eligible: ReadonlyMap<string, VisibleWidget>,
  current: ReadonlySet<string>,
  activeId: string | null,
): VisibleWidget[] {
  return [...eligible.values()]
    .filter((w) => !current.has(w.node_id))
    .sort((a, b) => {
      const diff = widgetPriority(b, activeId) - widgetPriority(a, activeId);
      return diff !== 0 ? diff : widgetArea(b) - widgetArea(a);
    });
}

function evictExcess(lru: string[], maxCount: number, activeId: string | null, evictedIds: string[]): void {
  while (lru.length > maxCount) {
    const idx = lru.findIndex((id) => id !== activeId);
    const [evicted] = lru.splice(idx >= 0 ? idx : 0, 1);
    if (evicted) evictedIds.push(evicted);
  }
}

export interface WidgetWheelPayload {
  x: number;
  y: number;
  dx: number;
  dy: number;
  mode: number;
  ctrl: boolean;
  meta: boolean;
  shift: boolean;
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/** Strictly parse a forwarded `{ type: "widgetWheel", ... }` payload from a sandboxed widget iframe. */
export function parseWidgetWheelMessage(raw: unknown): WidgetWheelPayload | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (r.type !== "widgetWheel") return null;
  if (!isFiniteNum(r.x) || !isFiniteNum(r.y) || !isFiniteNum(r.dx) || !isFiniteNum(r.dy)) return null;
  const mode = r.mode === 1 || r.mode === 2 ? r.mode : 0;
  return {
    x: r.x,
    y: r.y,
    dx: r.dx,
    dy: r.dy,
    mode,
    ctrl: r.ctrl === true,
    meta: r.meta === true,
    shift: r.shift === true,
  };
}

export interface WidgetPointerPayload {
  x: number;
  y: number;
}

/** Strictly parse a forwarded `{ type: "widgetPointer", x, y }` payload from a sandboxed widget iframe. */
export function parseWidgetPointerMessage(raw: unknown): WidgetPointerPayload | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (r.type !== "widgetPointer") return null;
  if (!isFiniteNum(r.x) || !isFiniteNum(r.y)) return null;
  return { x: r.x, y: r.y };
}

/** Undo Blink's CSS `zoom` division of pixel wheel deltas (`deltaMode === 0`) inside zoomed live iframes. */
export function unscaleWidgetWheelDeltas(wheel: WidgetWheelPayload, cssZoom: number): WidgetWheelPayload {
  if (wheel.mode !== 0 || !Number.isFinite(cssZoom) || cssZoom <= 0 || Math.abs(cssZoom - 1) < 1e-6) return wheel;
  return { ...wheel, dx: wheel.dx * cssZoom, dy: wheel.dy * cssZoom };
}

/** Map a local CSS pixel coordinate inside a scaled, possibly rotated widget iframe to canvas-relative pixels. */
export function projectWidgetPointToCanvas(
  widget: Pick<VisibleWidget, "screen_x" | "screen_y" | "screen_width" | "screen_height" | "zoom" | "rotation_rad">,
  localX: number,
  localY: number,
): { x: number; y: number } {
  const zoom = Math.max(0.01, widget.zoom);
  const cx = widget.screen_x + widget.screen_width * 0.5;
  const cy = widget.screen_y + widget.screen_height * 0.5;
  const rx = localX * zoom - widget.screen_width * 0.5;
  const ry = localY * zoom - widget.screen_height * 0.5;
  if (Math.abs(widget.rotation_rad) < 1e-6) return { x: cx + rx, y: cy + ry };
  const cos = Math.cos(widget.rotation_rad);
  const sin = Math.sin(widget.rotation_rad);
  return { x: cx + rx * cos - ry * sin, y: cy + rx * sin + ry * cos };
}

/** True when an event target lives inside a mounted DOM widget wrapper or HTML-in-Canvas drawable host. */
export function isWidgetOverlayTarget(target: EventTarget | null): boolean {
  return (
    typeof Element !== "undefined" &&
    target instanceof Element &&
    target.closest("[data-widget-id], [data-widget-drawable]") !== null
  );
}

export interface WidgetHoverBridgeDeps {
  getCanvasEl: () => EventTarget | undefined;
  readOrigin: () => { left: number; top: number } | null;
  canHover: () => boolean;
  forwardHover: (sx: number, sy: number) => boolean;
  clearHover: () => boolean;
  onRedrawNeeded: () => void;
}

/** Coordinate seamless canvas hover handoff across live DOM/iframe widget overlays and the canvas hover bridge. */
export function createWidgetHoverBridge(deps: WidgetHoverBridgeDeps): {
  notifyHoverPoint: (canvasX: number, canvasY: number) => void;
  notifyHoverClient: (clientX: number, clientY: number) => void;
  notifyHoverLeave: (relatedTarget: EventTarget | null) => void;
} {
  const notifyHoverPoint = (canvasX: number, canvasY: number): void => {
    if (!deps.canHover()) return;
    if (deps.forwardHover(canvasX, canvasY)) deps.onRedrawNeeded();
  };
  return {
    notifyHoverPoint,
    notifyHoverClient: (clientX, clientY) => {
      const origin = deps.readOrigin();
      if (origin) notifyHoverPoint(clientX - origin.left, clientY - origin.top);
    },
    notifyHoverLeave: (relatedTarget) => {
      if (relatedTarget === deps.getCanvasEl() || isWidgetOverlayTarget(relatedTarget)) return;
      if (deps.clearHover()) deps.onRedrawNeeded();
    },
  };
}

/**
 * Performance-budgeted LRU pool deciding which visible HTML widgets stay mounted live in DOM.
 *
 * - Keeps up to `maxCount` (default 4) readable visible widgets live simultaneously.
 * - Drops off-screen, zoomed-out, errored, or read-only widgets immediately (returning them in `evictedIds`).
 * - Prevents thrashing when >`maxCount` widgets are visible: idle newcomers only fill free slots,
 *   while selecting or activating a widget promotes it to MRU and evicts the oldest idle widget.
 */
export class LiveWidgetBudget {
  private readonly maxCount: number;
  private lru: string[] = [];

  constructor(maxCount = LIVE_WIDGET_MAX_COUNT) {
    this.maxCount = Math.max(1, maxCount);
  }

  has(nodeId: string): boolean {
    return this.lru.includes(nodeId);
  }

  touch(nodeId: string): void {
    const idx = this.lru.indexOf(nodeId);
    if (idx === -1 || idx === this.lru.length - 1) return;
    this.lru.splice(idx, 1);
    this.lru.push(nodeId);
  }

  reset(): void {
    this.lru = [];
  }

  reconcile(
    widgets: readonly VisibleWidget[],
    activeId: string | null,
    opts: LiveWidgetReconcileOptions,
  ): LiveWidgetReconcileResult {
    const currentSet = new Set(this.lru);
    const eligible = collectEligible(widgets, currentSet, opts);
    const evictedIds: string[] = [];
    this.lru = this.lru.filter((id) => {
      if (eligible.has(id)) return true;
      evictedIds.push(id);
      return false;
    });

    const newcomers = sortNewcomers(eligible, new Set(this.lru), activeId);
    let deferredNewcomers = false;
    for (const w of newcomers) {
      const wantsSlot = this.lru.length < this.maxCount || w.node_id === activeId || w.is_selected;
      if (!wantsSlot) continue;
      if (opts.deferNewMounts && w.node_id !== activeId) {
        deferredNewcomers = true;
        continue;
      }
      this.lru.push(w.node_id);
    }
    if (activeId && eligible.has(activeId)) this.touch(activeId);
    evictExcess(this.lru, this.maxCount, activeId, evictedIds);
    return { liveIds: new Set(this.lru), evictedIds, deferredNewcomers };
  }
}

export interface CaptureQueueOptions {
  isBusy?: (() => boolean) | undefined;
  scheduleIdle?: ((cb: () => void) => () => void) | undefined;
}

export interface SerializedCaptureQueue<TReq> {
  enqueue(key: string, req: TReq): void;
  defer(): void;
  resume(): void;
  reset(): void;
}

const DEFAULT_IDLE_QUIET_MS = 350;
const DEFAULT_IDLE_TIMEOUT_MS = 1000;

interface IdleCallbackWindow {
  requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  cancelIdleCallback?: (id: number) => void;
}

/** Schedule a non-urgent capture after a quiet delay + browser idle slot (returns a cancel handle). */
export function scheduleBrowserIdleCapture(cb: () => void, quietMs = DEFAULT_IDLE_QUIET_MS): () => void {
  let idleId: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    timer = null;
    const win = globalThis as unknown as IdleCallbackWindow;
    if (typeof win.requestIdleCallback === "function") {
      idleId = win.requestIdleCallback(
        () => {
          idleId = null;
          cb();
        },
        { timeout: DEFAULT_IDLE_TIMEOUT_MS },
      );
      return;
    }
    cb();
  }, quietMs);
  return () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (idleId !== null) {
      const win = globalThis as unknown as IdleCallbackWindow;
      win.cancelIdleCallback?.(idleId);
      idleId = null;
    }
  };
}

/** Strictly 1-at-a-time deduplicated FIFO async queue with idle gating and generation-based cancellation on reset. */
export function createSerializedCaptureQueue<TReq>(
  run: (key: string, req: TReq, isStale: () => boolean) => Promise<void>,
  opts?: CaptureQueueOptions,
): SerializedCaptureQueue<TReq> {
  const queue = new Map<string, TReq>();
  let running = false;
  let gen = 0;
  let cancelIdle: (() => void) | null = null;
  const clearIdle = (): void => {
    cancelIdle?.();
    cancelIdle = null;
  };
  const startNext = (): void => {
    if (running || opts?.isBusy?.()) return;
    const first = queue.entries().next();
    if (first.done) return;
    const [key, req] = first.value;
    queue.delete(key);
    running = true;
    const myGen = gen;
    void run(key, req, () => myGen !== gen)
      .catch(() => undefined)
      .finally(() => {
        running = false;
        if (myGen === gen) scheduleDrain();
      });
  };
  const scheduleDrain = (): void => {
    if (running || queue.size === 0) return;
    if (opts?.isBusy?.()) return clearIdle();
    if (!opts?.scheduleIdle) return startNext();
    if (cancelIdle !== null) return;
    cancelIdle = opts.scheduleIdle(() => {
      cancelIdle = null;
      startNext();
    });
  };
  return {
    enqueue(key, req): void {
      queue.set(key, req);
      scheduleDrain();
    },
    defer: clearIdle,
    resume: scheduleDrain,
    reset(): void {
      clearIdle();
      queue.clear();
      gen += 1;
    },
  };
}
