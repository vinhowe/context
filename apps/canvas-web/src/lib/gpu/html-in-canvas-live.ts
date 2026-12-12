import { makeImageTextureBindGroup } from "./image-assets.ts";
import {
  FULL_UV_RECT,
  type LiveDrawableSlice,
  type LiveDrawableUvRect,
  type LiveWidgetPose,
} from "./live-drawable-slice.ts";
import type { GpuDeviceLike, GpuPipelineLike, GpuTextureLike } from "./webgpu-types.ts";

export interface DrawableCanvasGeometryLike extends HTMLCanvasElement {
  requestPaint?: () => void;
  updateElementGeometry?: (el: Element, opts: { canvasTransform: DOMMatrix }) => void;
  clearElementGeometry?: (el: Element) => void;
}

export interface LiveDrawableHost {
  readonly hostEl: HTMLDivElement;
  readonly iframe: HTMLIFrameElement;
}

export interface LiveDrawableEntry {
  nodeId: string;
  element: HTMLElement;
  ready: boolean;
  needsUpload: boolean;
  pendingUvRect: LiveDrawableUvRect;
  uploadedUvRect: LiveDrawableUvRect;
  awaitingPaintForSlice: boolean;
  texture: GpuTextureLike | null;
  bindGroup: unknown;
  texW: number;
  texH: number;
  baseTexture: GpuTextureLike | null;
  baseBindGroup: unknown;
}

/** True when the browser supports live interactive WebGPU HTML-in-Canvas with `updateElementGeometry`. */
export function supportsLiveHtmlInCanvas(canvas: HTMLCanvasElement | null | undefined): boolean {
  if (!canvas) return false;
  const d = canvas as DrawableCanvasGeometryLike;
  return typeof d.updateElementGeometry === "function" && typeof DOMMatrix !== "undefined";
}

/**
 * Create a clipped `<div drawable>` wrapper containing a same-origin `<iframe>` for live WebGPU HTML-in-Canvas.
 * Clipping at the `<div drawable>` boundary keeps Blink's backing texture bounded while the inner `<iframe>`
 * preserves full widget CSS layout and crisp vector `zoom` at arbitrary canvas zoom levels.
 */
export function createLiveDrawableHost(nodeId: string, title: string): LiveDrawableHost {
  const hostEl = document.createElement("div");
  hostEl.setAttribute("drawable", "");
  hostEl.setAttribute("data-widget-drawable", nodeId);
  hostEl.style.cssText =
    "position:absolute;left:0;top:0;margin:0;padding:0;border:0;overflow:hidden;transform-origin:0 0;background:transparent;pointer-events:none;";

  const iframe = document.createElement("iframe");
  iframe.setAttribute("data-widget-sandbox", nodeId);
  iframe.title = title;
  iframe.referrerPolicy = "no-referrer";
  iframe.style.cssText =
    "position:absolute;left:0;top:0;margin:0;padding:0;border:0;transform-origin:0 0;background:transparent;pointer-events:none;";

  hostEl.appendChild(iframe);
  return { hostEl, iframe };
}

const geoTransformsBoxByDoc = new WeakMap<Document, boolean>();
const lastCanvasTransformByEl = new WeakMap<HTMLElement, string>();

function formatCanvasTransformKey(widget: LiveWidgetPose, slice: LiveDrawableSlice, z: number): string {
  return `${widget.screen_x},${widget.screen_y},${widget.screen_width},${widget.screen_height},${widget.rotation_rad},${slice.cropX},${slice.cropY},${slice.rasterScale},${z}`;
}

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
  slice: LiveDrawableSlice;
  skipGeometrySync?: boolean | undefined;
}

function buildCssTransform(widget: LiveWidgetPose, slice: LiveDrawableSlice, z: number): string {
  const k = Math.max(1, slice.rasterScale);
  const sz = z / k;
  const offX = slice.cropX * z;
  const offY = slice.cropY * z;
  if (Math.abs(widget.rotation_rad) < 1e-6) {
    return `translate3d(${widget.screen_x + offX}px, ${widget.screen_y + offY}px, 0) scale(${sz})`;
  }
  const cx = widget.screen_width * 0.5;
  const cy = widget.screen_height * 0.5;
  const rotDeg = (widget.rotation_rad * 180) / Math.PI;
  return `translate3d(${widget.screen_x}px, ${widget.screen_y}px, 0) translate(${cx}px, ${cy}px) rotate(${rotDeg}deg) translate(${-cx}px, ${-cy}px) translate(${offX}px, ${offY}px) scale(${sz})`;
}

function buildCanvasTransform(widget: LiveWidgetPose, slice: LiveDrawableSlice, z: number): DOMMatrix {
  const k = Math.max(1, slice.rasterScale);
  const offX = slice.cropX * z;
  const offY = slice.cropY * z;
  if (Math.abs(widget.rotation_rad) < 1e-6) {
    return new DOMMatrix().translate(widget.screen_x + offX, widget.screen_y + offY).scaleSelf(z / k);
  }
  const cx = widget.screen_width * 0.5;
  const cy = widget.screen_height * 0.5;
  const rotDeg = (widget.rotation_rad * 180) / Math.PI;
  return new DOMMatrix()
    .translate(widget.screen_x, widget.screen_y)
    .translateSelf(cx, cy)
    .rotateSelf(rotDeg)
    .translateSelf(-cx, -cy)
    .translateSelf(offX, offY)
    .scaleSelf(z / k);
}

function applyHostSliceStyles(host: LiveDrawableHost, slice: LiveDrawableSlice): boolean {
  const k = Math.max(1, slice.rasterScale);
  const entries: readonly [CSSStyleDeclaration, "width" | "height" | "zoom" | "left" | "top", string][] = [
    [host.iframe.style, "width", `${slice.worldW}px`],
    [host.iframe.style, "height", `${slice.worldH}px`],
    [host.iframe.style, "zoom", k === 1 ? "" : String(k)],
    [host.iframe.style, "left", slice.cropX === 0 ? "0px" : `${-slice.cropX}px`],
    [host.iframe.style, "top", slice.cropY === 0 ? "0px" : `${-slice.cropY}px`],
    [host.hostEl.style, "width", `${slice.hostCssW}px`],
    [host.hostEl.style, "height", `${slice.hostCssH}px`],
  ];
  let changed = false;
  for (const [style, prop, val] of entries) {
    if (style[prop] !== val) {
      style[prop] = val;
      changed = true;
    }
  }
  return changed;
}

function setHostPointerEvents(host: LiveDrawableHost, interactive: boolean): void {
  const pe = interactive ? "auto" : "none";
  if (host.hostEl.style.pointerEvents !== pe) host.hostEl.style.pointerEvents = pe;
  if (host.iframe.style.pointerEvents !== pe) host.iframe.style.pointerEvents = pe;
}

function applyCanvasElementGeometry(
  drawable: DrawableCanvasGeometryLike,
  hostEl: HTMLElement,
  pose: { widget: LiveWidgetPose; slice: LiveDrawableSlice; z: number },
  force: boolean,
): void {
  if (typeof drawable.updateElementGeometry !== "function") return;
  const key = formatCanvasTransformKey(pose.widget, pose.slice, pose.z);
  if (!force && lastCanvasTransformByEl.get(hostEl) === key) return;
  try {
    drawable.updateElementGeometry(hostEl, { canvasTransform: buildCanvasTransform(pose.widget, pose.slice, pose.z) });
    lastCanvasTransformByEl.set(hostEl, key);
  } catch {
    // Ignore detached/not-yet-laid-out frames until next layout pass.
  }
}

/**
 * Align a live `<div drawable><iframe>` child of `<canvas content="drawable">` with its rendered WebGPU quad
 * for native browser hit-testing, focus, text selection, pointer-event gating, and viewport-clipped crisp zoom.
 *
 * CSS `zoom` is placed only on the inner `<iframe>` (scaling both vector rasterization and its `-cropX/-cropY`
 * offset by `rasterScale`), while the outer `<div drawable>` clips to `hostCssW x hostCssH` with `zoom: 1`.
 * Returns `true` when any rasterization geometry (size, zoom, or crop offset) changed and needs repaint.
 */
export function syncLiveDrawableGeometry(
  canvas: HTMLCanvasElement,
  host: LiveDrawableHost,
  widget: LiveWidgetPose,
  opts: LiveDrawableGeometryOptions,
): boolean {
  const z = Math.max(0.01, widget.zoom);
  const rasterChanged = applyHostSliceStyles(host, opts.slice);
  setHostPointerEvents(host, opts.interactive && !opts.skipGeometrySync);
  if (opts.skipGeometrySync && !rasterChanged) return false;

  const nextTransform = doesUpdateElementGeometryTransformBox(canvas.ownerDocument)
    ? ""
    : buildCssTransform(widget, opts.slice, z);
  if (host.hostEl.style.transform !== nextTransform) host.hostEl.style.transform = nextTransform;

  if (typeof DOMMatrix !== "undefined") {
    applyCanvasElementGeometry(canvas, host.hostEl, { widget, slice: opts.slice, z }, rasterChanged);
  }
  return rasterChanged;
}

/**
 * Observe DOM mutations and pointer/input/scroll events inside a same-origin `<iframe drawable>` so every
 * hover, click, toggle, scroll, or animation schedules a coalesced WebGPU texture repaint.
 */
export function attachLiveIframeRepaintObservers(
  iframe: HTMLIFrameElement,
  onRepaint: () => void,
  onPointerDown?: () => void,
): () => void {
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
  if (onPointerDown) win.addEventListener("pointerdown", onPointerDown, opts);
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

const HOVER_COOLDOWN_MS = 180;

/**
 * Observe hover, focus, and direct taps on a live `<div drawable>` wrapper so sleeping background widgets
 * wake immediately to 60fps on pointer entry or focus, and return to background pacing shortly after leaving.
 */
export function attachLiveDrawableActivityListeners(
  hostEl: HTMLElement,
  onActiveChange: (active: boolean) => void,
  onPointerDown?: () => void,
): () => void {
  const ac = new AbortController();
  const passive = { passive: true, signal: ac.signal } as const;
  let hovered = false;
  let focused = false;
  let lastActive = false;
  let leaveTimer: ReturnType<typeof setTimeout> | null = null;

  const emit = (): void => {
    const next = hovered || focused;
    if (next === lastActive) return;
    lastActive = next;
    onActiveChange(next);
  };
  const clearLeave = (): void => {
    if (leaveTimer === null) return;
    clearTimeout(leaveTimer);
    leaveTimer = null;
  };
  const wakeHover = (): void => {
    clearLeave();
    hovered = true;
    emit();
  };
  const scheduleLeave = (): void => {
    clearLeave();
    leaveTimer = setTimeout(() => {
      leaveTimer = null;
      hovered = false;
      emit();
    }, HOVER_COOLDOWN_MS);
  };

  const setFocused = (next: boolean): void => {
    focused = next;
    emit();
  };
  hostEl.addEventListener("pointerenter", wakeHover, passive);
  hostEl.addEventListener("pointerleave", scheduleLeave, passive);
  hostEl.addEventListener(
    "pointerdown",
    (e) => {
      if (hostEl.style.contentVisibility === "hidden") e.stopPropagation();
      onPointerDown?.();
      wakeHover();
    },
    { signal: ac.signal },
  );
  hostEl.addEventListener("focusin", () => setFocused(true), passive);
  hostEl.addEventListener(
    "focusout",
    () => {
      queueMicrotask(() => {
        if (!ac.signal.aborted && !hostEl.contains(hostEl.ownerDocument.activeElement)) {
          setFocused(false);
        }
      });
    },
    passive,
  );

  return () => {
    ac.abort();
    clearLeave();
    if (lastActive) onActiveChange(false);
  };
}

/** Holds live drawable entries (`<div drawable><iframe>`) inside `HtmlInCanvasPool`. */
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

  register(nodeId: string, element: HTMLElement, waitForReady = false): LiveDrawableEntry {
    const prev = this.byId.get(nodeId);
    if (prev?.element === element) {
      if (!waitForReady) prev.ready = true;
      prev.needsUpload = true;
      return prev;
    }
    if (prev) this.destroyEntry(prev);
    const entry: LiveDrawableEntry = {
      nodeId,
      element,
      ready: !waitForReady,
      needsUpload: true,
      pendingUvRect: FULL_UV_RECT,
      uploadedUvRect: FULL_UV_RECT,
      awaitingPaintForSlice: false,
      texture: null,
      bindGroup: null,
      texW: 0,
      texH: 0,
      baseTexture: null,
      baseBindGroup: null,
    };
    this.byId.set(nodeId, entry);
    this.byEl.set(element, entry);
    return entry;
  }

  setReady(nodeId: string, ready: boolean): boolean {
    const entry = this.byId.get(nodeId);
    if (!entry || entry.ready === ready) return false;
    entry.ready = ready;
    if (ready) {
      entry.needsUpload = true;
      entry.awaitingPaintForSlice = false;
    }
    return true;
  }

  unregister(nodeId: string, element: HTMLElement, canvas: DrawableCanvasGeometryLike): void {
    lastCanvasTransformByEl.delete(element);
    const cur = this.byId.get(nodeId);
    if (!cur || cur.element !== element) return;
    this.destroyEntry(cur);
    this.byId.delete(nodeId);
    this.byEl.delete(element);
    try {
      canvas.clearElementGeometry?.(element);
    } catch {
      // Ignore if already detached.
    }
  }

  setPendingSlice(nodeId: string, uvRect: LiveDrawableUvRect, deferUntilPaint: boolean): boolean {
    const entry = this.byId.get(nodeId);
    if (!entry) return false;
    entry.needsUpload = true;
    entry.pendingUvRect = uvRect;
    if (deferUntilPaint && entry.texture !== null) entry.awaitingPaintForSlice = true;
    return true;
  }

  markDirty(nodeId: string): boolean {
    const entry = this.byId.get(nodeId);
    if (!entry) return false;
    entry.needsUpload = true;
    return true;
  }

  markChangedElements(changed: Element[], filter?: (nodeId: string) => boolean): boolean {
    let hit = false;
    for (const el of changed) {
      const entry = this.byEl.get(el);
      if (!entry || (filter && !filter(entry.nodeId))) continue;
      entry.needsUpload = true;
      entry.awaitingPaintForSlice = false;
      hit = true;
    }
    return hit;
  }

  rebindPipeline(device: GpuDeviceLike, pipeline: GpuPipelineLike, sampler: unknown): void {
    for (const entry of this.byId.values()) {
      if (entry.texture) entry.bindGroup = makeImageTextureBindGroup(device, pipeline, sampler, entry.texture);
      if (entry.baseTexture) {
        entry.baseBindGroup = makeImageTextureBindGroup(device, pipeline, sampler, entry.baseTexture);
      }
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
    entry.baseTexture?.destroy();
    entry.baseTexture = null;
    entry.baseBindGroup = null;
  }
}
