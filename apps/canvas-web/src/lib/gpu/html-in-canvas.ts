import type { ImageAssetDescriptor } from "../wasm/types.ts";
import { buildRestingWidgetSrcdoc } from "../widget-srcdoc.ts";
import { type DrawableCanvasGeometryLike, LiveDrawableStore, type LiveDrawableEntry } from "./html-in-canvas-live.ts";
import { clampWidgetCssDim, createRestingWidgetIframe } from "./html-snapshot-capture.ts";
import { hashString64, makeImageTextureBindGroup, type ResolvedSlot } from "./image-assets.ts";
import { IMAGE_STATE_TEXTURE } from "./image-shader.ts";
import { TEX_USAGE_COPY_DST, TEX_USAGE_RENDER_TARGET, TEX_USAGE_SAMPLED } from "./webgpu-helpers.ts";
import type { GpuDeviceLike, GpuPipelineLike, GpuTextureLike } from "./webgpu-types.ts";

const MAX_POOLED_WIDGETS = 24;

export interface WidgetHtmlSource {
  html: string;
  title?: string | null | undefined;
  revisionKey: string;
}

export interface ElementImageLike {
  readonly width: number;
  readonly height: number;
  close?: () => void;
}

export interface DrawableCanvasLike extends HTMLCanvasElement {
  content?: string;
  requestPaint?: () => void;
  getElementImageDefaultSize?: (el: Element) => { width: number; height: number };
  captureElementImage?: (el: Element) => ElementImageLike;
}

interface PaintEventLike extends Event {
  changedElements?: Element[];
}

interface HtmlWidgetSlot {
  nodeId: string;
  iframe: HTMLIFrameElement;
  srcKey: string;
  cssW: number;
  cssH: number;
  dpr: number;
  ready: boolean;
  needsUpload: boolean;
  texture: GpuTextureLike | null;
  bindGroup: unknown;
  texW: number;
  texH: number;
}

export interface HtmlInCanvasPoolDeps {
  canvas: DrawableCanvasLike;
  device: GpuDeviceLike;
  pipeline: GpuPipelineLike;
  sampler: unknown;
  maxDim: number;
}

/** Feature-detect Chrome 156+ / Electron 45+ WebGPU HTML-in-Canvas (`content="drawable"` + `drawElementImageToTexture`). */
export function supportsHtmlInCanvas(canvas: HTMLCanvasElement | null | undefined, device: GpuDeviceLike): boolean {
  if (!canvas || typeof device.queue.drawElementImageToTexture !== "function") return false;
  const drawable = canvas as DrawableCanvasLike;
  if (!("content" in drawable)) return false;
  return (
    typeof drawable.getElementImageDefaultSize === "function" || typeof drawable.captureElementImage === "function"
  );
}

function clampTexDim(value: number, maxDim: number): number {
  if (!Number.isFinite(value) || value < 1) return 1;
  return Math.max(1, Math.min(maxDim, Math.round(value)));
}

/** Manages pooled scriptless `<iframe drawable>` elements inside `<canvas content="drawable">` for WebGPU compositing. */
export class HtmlInCanvasPool {
  private readonly deps: HtmlInCanvasPoolDeps;
  private readonly slots = new Map<string, HtmlWidgetSlot>();
  private readonly slotByEl = new WeakMap<Element, HtmlWidgetSlot>();
  private readonly live = new LiveDrawableStore();
  private sources = new Map<string, WidgetHtmlSource>();
  private onDirty: (() => void) | undefined;
  private disposed = false;

  private readonly handlePaint = (ev: Event): void => {
    if (this.disposed) return;
    const changed = (ev as PaintEventLike).changedElements;
    const dirty = Array.isArray(changed) && changed.length > 0 ? this.markChangedList(changed) : this.markAllDirty();
    if (dirty) {
      this.uploadDirtyLiveEntries();
      this.onDirty?.();
    }
  };

  private uploadDirtyLiveEntries(): void {
    for (const entry of this.live.values()) {
      if (entry.needsUpload) this.uploadSlotTexture(entry);
    }
  }

  private markChangedList(changed: Element[]): boolean {
    const hitResting = this.markChangedElements(changed);
    const hitLive = this.live.markChangedElements(changed);
    return hitResting || hitLive;
  }

  private markAllDirty(): boolean {
    for (const slot of this.slots.values()) slot.needsUpload = true;
    return this.live.markAllDirty() || this.slots.size > 0;
  }

  private markChangedElements(changed: Element[]): boolean {
    let hit = false;
    for (const el of changed) {
      const slot = this.slotByEl.get(el);
      if (!slot) continue;
      slot.needsUpload = true;
      hit = true;
    }
    return hit;
  }

  constructor(deps: HtmlInCanvasPoolDeps) {
    this.deps = deps;
    deps.canvas.setAttribute("content", "drawable");
    deps.canvas.addEventListener("paint", this.handlePaint);
  }

  setOnDirty(cb: (() => void) | undefined): void {
    this.onDirty = cb;
  }

  get liveCount(): number {
    return this.live.size;
  }

  registerLiveElement(nodeId: string, iframe: HTMLIFrameElement): void {
    if (this.disposed) return;
    const resting = this.slots.get(nodeId);
    if (resting) {
      this.evictSlot(nodeId, resting);
      this.slots.delete(nodeId);
    }
    this.live.register(nodeId, iframe);
    this.deps.canvas.requestPaint?.();
    this.onDirty?.();
  }

  unregisterLiveElement(nodeId: string, iframe: HTMLIFrameElement): void {
    this.live.unregister(nodeId, iframe, this.deps.canvas as DrawableCanvasGeometryLike);
    this.onDirty?.();
  }

  notifyLiveRepaint(nodeId: string): void {
    if (this.disposed || !this.live.markDirty(nodeId)) return;
    this.deps.canvas.requestPaint?.();
    this.onDirty?.();
  }

  rebindPipeline(pipeline: GpuPipelineLike): void {
    this.deps.pipeline = pipeline;
    for (const slot of this.slots.values()) {
      if (slot.texture) {
        slot.bindGroup = makeImageTextureBindGroup(this.deps.device, pipeline, this.deps.sampler, slot.texture);
      }
    }
    this.live.rebindPipeline(this.deps.device, pipeline, this.deps.sampler);
  }

  syncSources(next: ReadonlyMap<string, WidgetHtmlSource>): void {
    if (this.disposed) return;
    this.sources = new Map(next);
    for (const [nodeId, slot] of this.slots) {
      if (!this.sources.has(nodeId)) this.evictSlot(nodeId, slot);
    }
  }

  private resolveLiveSlot(nodeId: string): ResolvedSlot | null | undefined {
    const liveEntry = this.live.get(nodeId);
    if (!liveEntry) return undefined;
    if (this.uploadSlotTexture(liveEntry) && liveEntry.bindGroup) {
      return { state: IMAGE_STATE_TEXTURE, bindGroup: liveEntry.bindGroup };
    }
    return null;
  }

  resolve(desc: ImageAssetDescriptor, isDark: boolean): ResolvedSlot | null {
    if (this.disposed || !desc.node_id) return null;
    const liveResult = this.resolveLiveSlot(desc.node_id);
    if (liveResult !== undefined) return liveResult;
    const source = this.sources.get(desc.node_id);
    if (!source || source.html.trim().length === 0) return null;

    const slot = this.ensureSlot(desc.node_id);
    const cssW = clampWidgetCssDim(desc.world_width);
    const cssH = clampWidgetCssDim(desc.world_height);
    const srcKey = `${source.revisionKey}:${isDark ? "d" : "l"}:${hashString64(source.html)}`;
    this.syncSlotDom(slot, source, { cssW, cssH, isDark, srcKey });

    if (!slot.ready) return null;
    if (!this.uploadSlotTexture(slot)) return null;
    return slot.bindGroup ? { state: IMAGE_STATE_TEXTURE, bindGroup: slot.bindGroup } : null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.deps.canvas.removeEventListener("paint", this.handlePaint);
    for (const [nodeId, slot] of this.slots) this.evictSlot(nodeId, slot);
    this.slots.clear();
    this.live.dispose();
    this.sources.clear();
  }

  private ensureSlot(nodeId: string): HtmlWidgetSlot {
    const existing = this.slots.get(nodeId);
    if (existing) {
      this.slots.delete(nodeId);
      this.slots.set(nodeId, existing);
      return existing;
    }
    const iframe = createRestingWidgetIframe(nodeId);
    const slot: HtmlWidgetSlot = {
      nodeId,
      iframe,
      srcKey: "",
      cssW: 0,
      cssH: 0,
      dpr: 0,
      ready: false,
      needsUpload: true,
      texture: null,
      bindGroup: null,
      texW: 0,
      texH: 0,
    };
    iframe.addEventListener("load", () => {
      if (this.disposed || this.slots.get(nodeId) !== slot) return;
      slot.ready = true;
      slot.needsUpload = true;
      this.deps.canvas.requestPaint?.();
      this.onDirty?.();
      if (typeof globalThis.requestAnimationFrame === "function") {
        globalThis.requestAnimationFrame(() => {
          if (this.disposed || this.slots.get(nodeId) !== slot) return;
          slot.needsUpload = true;
          this.deps.canvas.requestPaint?.();
          this.onDirty?.();
        });
      }
    });
    this.deps.canvas.appendChild(iframe);
    this.slotByEl.set(iframe, slot);
    this.slots.set(nodeId, slot);
    this.enforcePoolLimit();
    return slot;
  }

  private enforcePoolLimit(): void {
    for (const [oldId, oldSlot] of this.slots) {
      if (this.slots.size <= MAX_POOLED_WIDGETS) break;
      this.evictSlot(oldId, oldSlot);
    }
  }

  private evictSlot(nodeId: string, slot: HtmlWidgetSlot): void {
    this.slots.delete(nodeId);
    this.slotByEl.delete(slot.iframe);
    slot.texture?.destroy();
    slot.texture = null;
    slot.bindGroup = null;
    slot.iframe.srcdoc = "";
    slot.iframe.remove();
  }

  private syncSlotDom(
    slot: HtmlWidgetSlot,
    source: WidgetHtmlSource,
    cfg: { cssW: number; cssH: number; isDark: boolean; srcKey: string },
  ): void {
    const dpr = globalThis.devicePixelRatio || 1;
    if (slot.cssW !== cfg.cssW || slot.cssH !== cfg.cssH || slot.dpr !== dpr) {
      slot.cssW = cfg.cssW;
      slot.cssH = cfg.cssH;
      slot.dpr = dpr;
      slot.iframe.style.width = `${cfg.cssW}px`;
      slot.iframe.style.height = `${cfg.cssH}px`;
      slot.needsUpload = true;
    }
    if (slot.srcKey !== cfg.srcKey) {
      slot.srcKey = cfg.srcKey;
      slot.ready = false;
      slot.needsUpload = true;
      slot.iframe.srcdoc = buildRestingWidgetSrcdoc({
        html: source.html,
        title: source.title,
        isDark: cfg.isDark,
      });
    }
  }

  private ensureSlotTexture(slot: HtmlWidgetSlot | LiveDrawableEntry, w: number, h: number): boolean {
    const sizeChanged = slot.texW !== w || slot.texH !== h || slot.texture === null;
    if (!sizeChanged) return false;
    slot.texture?.destroy();
    const texture = this.deps.device.createTexture({
      size: [w, h],
      format: "rgba8unorm",
      usage: TEX_USAGE_SAMPLED | TEX_USAGE_COPY_DST | TEX_USAGE_RENDER_TARGET,
    });
    slot.texture = texture;
    slot.bindGroup = makeImageTextureBindGroup(this.deps.device, this.deps.pipeline, this.deps.sampler, texture);
    slot.texW = w;
    slot.texH = h;
    return true;
  }

  private readDefaultTexSize(iframe: HTMLIFrameElement): { w: number; h: number } | null {
    const sizeFn = this.deps.canvas.getElementImageDefaultSize;
    if (!sizeFn) return null;
    try {
      const defSize = sizeFn.call(this.deps.canvas, iframe);
      return this.clampValidTexSize(defSize.width, defSize.height);
    } catch {
      return null;
    }
  }

  private captureSlotImage(iframe: HTMLIFrameElement): ElementImageLike | null {
    const captureFn = this.deps.canvas.captureElementImage;
    if (!captureFn) return null;
    try {
      return captureFn.call(this.deps.canvas, iframe);
    } catch {
      return null;
    }
  }

  private clampValidTexSize(width: number, height: number): { w: number; h: number } | null {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return null;
    return { w: clampTexDim(width, this.deps.maxDim), h: clampTexDim(height, this.deps.maxDim) };
  }

  private resolveUploadSource(
    iframe: HTMLIFrameElement,
  ): { source: HTMLElement | ElementImageLike; size: { w: number; h: number }; close?: () => void } | null {
    if (typeof this.deps.canvas.getElementImageDefaultSize === "function") {
      const size = this.readDefaultTexSize(iframe);
      return size ? { source: iframe, size } : null;
    }
    const captured = this.captureSlotImage(iframe);
    if (!captured) return null;
    const size = this.clampValidTexSize(captured.width, captured.height);
    if (!size) {
      captured.close?.();
      return null;
    }
    return { source: captured, size, ...(captured.close ? { close: () => captured.close?.() } : {}) };
  }

  private uploadSlotTexture(slot: HtmlWidgetSlot | LiveDrawableEntry): boolean {
    const drawFn = this.deps.device.queue.drawElementImageToTexture;
    if (!drawFn) return false;
    if (slot.texture && !slot.needsUpload) return true;
    const resolved = this.resolveUploadSource(slot.iframe);
    if (!resolved) return slot.texture !== null && slot.bindGroup !== null;
    try {
      this.ensureSlotTexture(slot, resolved.size.w, resolved.size.h);
      if (!slot.texture) return false;
      drawFn.call(this.deps.device.queue, { source: resolved.source }, { texture: slot.texture });
      slot.needsUpload = false;
      return true;
    } catch {
      return slot.texture !== null && slot.bindGroup !== null;
    } finally {
      resolved.close?.();
    }
  }
}
