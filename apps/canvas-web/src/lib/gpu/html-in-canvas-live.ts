import type { VisibleWidget } from "../wasm/widget-types.ts";
import { makeImageTextureBindGroup } from "./image-assets.ts";
import type { GpuDeviceLike, GpuPipelineLike, GpuTextureLike } from "./webgpu-types.ts";

export interface DrawableCanvasGeometryLike extends HTMLCanvasElement {
  requestPaint?: () => void;
  updateElementGeometry?: (el: Element, opts: { canvasTransform: DOMMatrix }) => void;
  clearElementGeometry?: (el: Element) => void;
}

export interface LiveDrawableEntry {
  nodeId: string;
  iframe: HTMLIFrameElement;
  needsUpload: boolean;
  texture: GpuTextureLike | null;
  bindGroup: unknown;
  texW: number;
  texH: number;
}

/** True when the browser supports live interactive WebGPU HTML-in-Canvas with `updateElementGeometry`. */
export function supportsLiveHtmlInCanvas(canvas: HTMLCanvasElement | null | undefined): boolean {
  if (!canvas) return false;
  const d = canvas as DrawableCanvasGeometryLike;
  return typeof d.updateElementGeometry === "function" && typeof DOMMatrix !== "undefined";
}

/** Create a same-origin `<iframe drawable>` child for live WebGPU HTML-in-Canvas compositing. */
export function createLiveDrawableIframe(nodeId: string, title: string): HTMLIFrameElement {
  const iframe = document.createElement("iframe");
  iframe.setAttribute("drawable", "");
  iframe.setAttribute("data-widget-sandbox", nodeId);
  iframe.title = title;
  iframe.referrerPolicy = "no-referrer";
  iframe.style.cssText =
    "position:absolute;left:0;top:0;margin:0;padding:0;border:0;transform-origin:0 0;background:transparent;pointer-events:none;";
  return iframe;
}

type LiveWidgetGeometry = Pick<
  VisibleWidget,
  "screen_x" | "screen_y" | "screen_width" | "screen_height" | "zoom" | "rotation_rad"
>;

const geoTransformsBoxByDoc = new WeakMap<Document, boolean>();

function probeUpdateElementGeometryTransformsBox(doc: Document): boolean {
  if (typeof DOMMatrix === "undefined") return false;
  const c = doc.createElement("canvas") as DrawableCanvasGeometryLike;
  if (typeof c.updateElementGeometry !== "function") return false;
  c.setAttribute("content", "drawable");
  c.style.cssText = "position:fixed;left:0;top:0;width:200px;height:200px;visibility:hidden;pointer-events:none;";
  const d = doc.createElement("div");
  d.setAttribute("drawable", "");
  d.style.cssText = "position:absolute;left:0;top:0;width:10px;height:10px;transform-origin:0 0;";
  c.appendChild(d);
  try {
    doc.body.appendChild(c);
    const baseLeft = d.getBoundingClientRect().left;
    c.updateElementGeometry(d, { canvasTransform: new DOMMatrix().translate(100, 0) });
    return Math.abs(d.getBoundingClientRect().left - baseLeft - 100) < 1;
  } catch {
    return false;
  } finally {
    c.remove();
  }
}

function doesUpdateElementGeometryTransformBox(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  const cached = geoTransformsBoxByDoc.get(doc);
  if (cached !== undefined) return cached;
  const result = probeUpdateElementGeometryTransformsBox(doc);
  geoTransformsBoxByDoc.set(doc, result);
  return result;
}

export interface LiveDrawableGeometryOptions {
  interactive: boolean;
  rasterScale?: number | undefined;
}

function buildCssTransform(widget: LiveWidgetGeometry, z: number, k: number): string {
  const sx = widget.screen_x / k;
  const sy = widget.screen_y / k;
  const sz = z / k;
  if (Math.abs(widget.rotation_rad) < 1e-6) {
    return `translate3d(${sx}px, ${sy}px, 0) scale(${sz})`;
  }
  const cx = (widget.screen_width * 0.5) / k;
  const cy = (widget.screen_height * 0.5) / k;
  const rotDeg = (widget.rotation_rad * 180) / Math.PI;
  return `translate3d(${sx}px, ${sy}px, 0) translate(${cx}px, ${cy}px) rotate(${rotDeg}deg) translate(${-cx}px, ${-cy}px) scale(${sz})`;
}

function buildCanvasTransform(widget: LiveWidgetGeometry, z: number, k: number): DOMMatrix {
  const m = new DOMMatrix().translate(widget.screen_x / k, widget.screen_y / k);
  if (Math.abs(widget.rotation_rad) >= 1e-6) {
    const cx = (widget.screen_width * 0.5) / k;
    const cy = (widget.screen_height * 0.5) / k;
    const rotDeg = (widget.rotation_rad * 180) / Math.PI;
    m.translateSelf(cx, cy).rotateSelf(rotDeg).translateSelf(-cx, -cy);
  }
  return m.scaleSelf(z / k);
}

function applyDrawableSizing(iframe: HTMLIFrameElement, widthPx: string, heightPx: string, zoomStr: string): boolean {
  let changed = false;
  if (iframe.style.width !== widthPx) {
    iframe.style.width = widthPx;
    changed = true;
  }
  if (iframe.style.height !== heightPx) {
    iframe.style.height = heightPx;
    changed = true;
  }
  if (iframe.style.zoom !== zoomStr) {
    iframe.style.zoom = zoomStr;
    changed = true;
  }
  return changed;
}

/**
 * Align a live `<iframe drawable>` child of `<canvas content="drawable">` with its rendered WebGPU quad
 * for native browser hit-testing, focus, text selection, pointer-event gating, and crisp zoomed rasterization.
 *
 * When `rasterScale > 1`, CSS `zoom` scales Blink's vector rasterization to `rasterScale * dpr` without
 * changing internal CSS layout width; translations and scale divide by `rasterScale` so hit-testing stays 1:1.
 * Returns `true` when backing raster dimensions (`width`, `height`, or CSS `zoom`) changed and need repaint.
 */
export function syncLiveDrawableGeometry(
  canvas: HTMLCanvasElement,
  iframe: HTMLIFrameElement,
  widget: LiveWidgetGeometry,
  opts: LiveDrawableGeometryOptions,
): boolean {
  const z = Math.max(0.01, widget.zoom);
  const k = Math.max(1, opts.rasterScale ?? 1);
  const widthPx = `${Math.max(1, Math.round(widget.screen_width / z))}px`;
  const heightPx = `${Math.max(1, Math.round(widget.screen_height / z))}px`;
  const rasterChanged = applyDrawableSizing(iframe, widthPx, heightPx, k === 1 ? "" : String(k));
  iframe.style.pointerEvents = opts.interactive ? "auto" : "none";

  const nextTransform = doesUpdateElementGeometryTransformBox(canvas.ownerDocument)
    ? ""
    : buildCssTransform(widget, z, k);
  if (iframe.style.transform !== nextTransform) iframe.style.transform = nextTransform;

  const drawable = canvas as DrawableCanvasGeometryLike;
  if (typeof drawable.updateElementGeometry === "function" && typeof DOMMatrix !== "undefined") {
    try {
      drawable.updateElementGeometry(iframe, { canvasTransform: buildCanvasTransform(widget, z, k) });
    } catch {
      // Ignore detached/not-yet-laid-out frames until next layout pass.
    }
  }
  return rasterChanged;
}

/**
 * Observe DOM mutations and pointer/input/scroll events inside a same-origin `<iframe drawable>` so every
 * hover, click, toggle, scroll, or animation schedules a coalesced WebGPU texture repaint.
 */
export function attachLiveIframeRepaintObservers(iframe: HTMLIFrameElement, onRepaint: () => void): () => void {
  let doc: Document | null = null;
  let win: Window | null = null;
  try {
    doc = iframe.contentDocument;
    win = iframe.contentWindow;
  } catch {
    return () => undefined;
  }
  if (!doc || !win) return () => undefined;

  let rafId = 0;
  const schedule = (): void => {
    if (rafId !== 0) return;
    rafId = globalThis.requestAnimationFrame(() => {
      rafId = 0;
      onRepaint();
    });
  };

  const ac = new AbortController();
  const opts = { passive: true, capture: true, signal: ac.signal } as const;
  for (const type of ["pointerdown", "pointerup", "pointerleave", "input", "change", "keydown", "scroll"]) {
    win.addEventListener(type, schedule, opts);
  }
  let mo: MutationObserver | null = null;
  if (typeof MutationObserver !== "undefined") {
    mo = new MutationObserver(schedule);
    mo.observe(doc.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  }
  schedule();

  return () => {
    ac.abort();
    mo?.disconnect();
    if (rafId !== 0) globalThis.cancelAnimationFrame(rafId);
  };
}

/** Holds live same-origin `<iframe drawable>` entries inside `HtmlInCanvasPool`. */
export class LiveDrawableStore {
  private readonly byId = new Map<string, LiveDrawableEntry>();
  private readonly byEl = new WeakMap<Element, LiveDrawableEntry>();

  get size(): number {
    return this.byId.size;
  }

  get(nodeId: string): LiveDrawableEntry | undefined {
    return this.byId.get(nodeId);
  }

  values(): IterableIterator<LiveDrawableEntry> {
    return this.byId.values();
  }

  register(nodeId: string, iframe: HTMLIFrameElement): LiveDrawableEntry {
    const prev = this.byId.get(nodeId);
    if (prev?.iframe === iframe) {
      prev.needsUpload = true;
      return prev;
    }
    if (prev) this.destroyEntry(prev);
    const entry: LiveDrawableEntry = {
      nodeId,
      iframe,
      needsUpload: true,
      texture: null,
      bindGroup: null,
      texW: 0,
      texH: 0,
    };
    this.byId.set(nodeId, entry);
    this.byEl.set(iframe, entry);
    return entry;
  }

  unregister(nodeId: string, iframe: HTMLIFrameElement, canvas: DrawableCanvasGeometryLike): void {
    const cur = this.byId.get(nodeId);
    if (!cur || cur.iframe !== iframe) return;
    this.destroyEntry(cur);
    this.byId.delete(nodeId);
    this.byEl.delete(iframe);
    try {
      canvas.clearElementGeometry?.(iframe);
    } catch {
      // Ignore if already detached.
    }
  }

  markDirty(nodeId: string): boolean {
    const entry = this.byId.get(nodeId);
    if (!entry) return false;
    entry.needsUpload = true;
    return true;
  }

  markAllDirty(): boolean {
    for (const entry of this.byId.values()) entry.needsUpload = true;
    return this.byId.size > 0;
  }

  markChangedElements(changed: Element[]): boolean {
    let hit = false;
    for (const el of changed) {
      const entry = this.byEl.get(el);
      if (!entry) continue;
      entry.needsUpload = true;
      hit = true;
    }
    return hit;
  }

  rebindPipeline(device: GpuDeviceLike, pipeline: GpuPipelineLike, sampler: unknown): void {
    for (const entry of this.byId.values()) {
      if (entry.texture) entry.bindGroup = makeImageTextureBindGroup(device, pipeline, sampler, entry.texture);
    }
  }

  dispose(): void {
    for (const entry of this.byId.values()) this.destroyEntry(entry);
    this.byId.clear();
  }

  private destroyEntry(entry: LiveDrawableEntry): void {
    entry.texture?.destroy();
    entry.texture = null;
    entry.bindGroup = null;
  }
}
