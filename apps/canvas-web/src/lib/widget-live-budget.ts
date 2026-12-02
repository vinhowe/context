import type { WidgetHtmlSource } from "./gpu/html-in-canvas.ts";
import type { VisibleWidget } from "./wasm/widget-types.ts";

/** Hard cap on simultaneously mounted live HTML widget iframes to bound RAM & compositor layers. */
export const LIVE_WIDGET_MAX_COUNT = 4;
/** Minimum canvas zoom at which resting HTML widgets mount live (matches Rust Z-split threshold). */
export const LIVE_WIDGET_MIN_ZOOM = 0.45;
/** Lower hysteresis threshold below which already-live resting HTML widgets evict cleanly. */
export const LIVE_WIDGET_EVICT_ZOOM = 0.38;
/** Minimum physical CSS dimensions for a resting HTML widget to mount live (matches Rust). */
export const LIVE_WIDGET_MIN_SCREEN_W = 140;
export const LIVE_WIDGET_MIN_SCREEN_H = 100;
const LIVE_WIDGET_EVICT_SCREEN_W = 115;
const LIVE_WIDGET_EVICT_SCREEN_H = 82;

export interface LiveWidgetReconcileOptions {
  readOnly: boolean;
  erroredIds: ReadonlySet<string>;
}

export interface LiveWidgetReconcileResult {
  liveIds: ReadonlySet<string>;
  evictedIds: string[];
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
  if (!w.html?.trim() || w.error_message || erroredIds.has(w.node_id)) return false;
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

/** Build the HTML-in-Canvas source map for visible widgets, preferring live DOM snapshots when captured. */
export function buildWidgetHtmlSources(
  visible: readonly VisibleWidget[],
  domSnapshots: ReadonlyMap<string, { html: string; rev: number }>,
): Map<string, WidgetHtmlSource> {
  const out = new Map<string, WidgetHtmlSource>();
  for (const w of visible) {
    const live = domSnapshots.get(w.node_id);
    const html = live?.html ?? w.html ?? "";
    if (html.trim().length === 0) continue;
    out.set(w.node_id, {
      html,
      title: w.title ?? w.bundle_id,
      revisionKey: live ? `dom:${live.rev}` : `src:${w.state_json.length}`,
    });
  }
  return out;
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
    for (const w of newcomers) {
      if (this.lru.length < this.maxCount || w.node_id === activeId || w.is_selected) {
        this.lru.push(w.node_id);
      }
    }
    if (activeId && eligible.has(activeId)) this.touch(activeId);
    evictExcess(this.lru, this.maxCount, activeId, evictedIds);
    return { liveIds: new Set(this.lru), evictedIds };
  }
}

export interface SerializedCaptureQueue<TReq> {
  enqueue(key: string, req: TReq): void;
  reset(): void;
}

/** Strictly 1-at-a-time deduplicated FIFO async queue with generation-based cancellation on reset. */
export function createSerializedCaptureQueue<TReq>(
  run: (key: string, req: TReq, isStale: () => boolean) => Promise<void>,
): SerializedCaptureQueue<TReq> {
  const queue = new Map<string, TReq>();
  let running = false;
  let gen = 0;

  const drain = (): void => {
    if (running) return;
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
        if (myGen === gen) drain();
      });
  };

  return {
    enqueue(key, req): void {
      queue.set(key, req);
      drain();
    },
    reset(): void {
      queue.clear();
      gen += 1;
    },
  };
}
