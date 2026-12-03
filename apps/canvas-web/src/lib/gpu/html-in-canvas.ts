import type { ImageAssetDescriptor } from "../wasm/types.ts";
import { isSafeImageDataUrl } from "../wasm/widget-types.ts";
import { type LiveDrawableEntry, LiveDrawableStore } from "./html-in-canvas-live.ts";
import { captureGpuTextureDataUrl } from "./html-snapshot-capture.ts";
import { makeImageTextureBindGroup, type ResolvedSlot } from "./image-assets.ts";
import { IMAGE_STATE_TEXTURE } from "./image-shader.ts";
import {
  type DrawableActivityTier,
  LiveDrawableScheduler,
  type LiveDrawableSchedulerOptions,
} from "./live-drawable-scheduler.ts";
import { isFullUvRect, type LiveDrawableUvRect, uvRectCovers } from "./live-drawable-slice.ts";
import {
  TEX_USAGE_COPY_DST,
  TEX_USAGE_COPY_SRC,
  TEX_USAGE_RENDER_TARGET,
  TEX_USAGE_SAMPLED,
} from "./webgpu-helpers.ts";
import type { GpuDeviceLike, GpuPipelineLike } from "./webgpu-types.ts";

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

export interface HtmlInCanvasPoolDeps {
  canvas: DrawableCanvasLike;
  device: GpuDeviceLike;
  pipeline: GpuPipelineLike;
  sampler: unknown;
  maxDim: number;
  scheduler?: Omit<LiveDrawableSchedulerOptions, "onRequestPaint"> | undefined;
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

/** Manages live drawable host elements (`<div drawable><iframe>`) inside `<canvas content="drawable">` for single-canvas WebGPU compositing. */
export class HtmlInCanvasPool {
  private readonly deps: HtmlInCanvasPoolDeps;
  private readonly live = new LiveDrawableStore();
  private readonly scheduler: LiveDrawableScheduler;
  private onDirty: (() => void) | undefined;
  private paintScheduled = false;
  private disposed = false;

  private readonly handlePaint = (ev: Event): void => {
    if (this.disposed) return;
    this.paintScheduled = false;
    const changed = (ev as PaintEventLike).changedElements;
    const canUpload = (id: string): boolean => this.scheduler.canUpload(id);
    if (Array.isArray(changed) && changed.length > 0) this.live.markChangedElements(changed, canUpload);
    else this.live.markAllDirty(canUpload);
    if (this.uploadDirtyLiveEntries()) this.onDirty?.();
  };

  constructor(deps: HtmlInCanvasPoolDeps) {
    this.deps = deps;
    this.scheduler = new LiveDrawableScheduler({
      ...deps.scheduler,
      onRequestPaint: (nodeId) => this.requestScheduledPaint(nodeId),
    });
    deps.canvas.setAttribute("content", "drawable");
    deps.canvas.addEventListener("paint", this.handlePaint);
  }

  setOnDirty(cb: (() => void) | undefined): void {
    this.onDirty = cb;
  }

  get liveCount(): number {
    return this.live.size;
  }

  private scheduleCanvasPaint(force = false): boolean {
    const reqPaint = this.deps.canvas.requestPaint;
    if (typeof reqPaint !== "function") return false;
    if (force || !this.paintScheduled) {
      this.paintScheduled = true;
      reqPaint.call(this.deps.canvas);
    }
    return true;
  }

  private requestScheduledPaint(nodeId: string): void {
    if (this.disposed || !this.live.markDirty(nodeId)) return;
    if (!this.scheduleCanvasPaint(true)) this.onDirty?.();
  }

  setYielded(yielded: boolean): void {
    if (this.disposed) return;
    this.scheduler.setYielded(yielded);
  }

  setElementTier(nodeId: string, tier: DrawableActivityTier): void {
    if (this.disposed) return;
    this.scheduler.setTier(nodeId, tier);
  }

  registerLiveElement(nodeId: string, element: HTMLElement, opts?: { waitForReady?: boolean }): void {
    if (this.disposed) return;
    const waitForReady = opts?.waitForReady === true;
    this.live.register(nodeId, element, waitForReady);
    this.scheduler.register(nodeId, element);
    if (!waitForReady && this.scheduler.canUpload(nodeId)) {
      this.scheduleCanvasPaint();
      this.onDirty?.();
    }
  }

  setLiveElementReady(nodeId: string, ready: boolean): void {
    if (this.disposed || !this.live.setReady(nodeId, ready)) return;
    if (ready && this.scheduler.canUpload(nodeId)) this.scheduleCanvasPaint();
    this.onDirty?.();
  }

  unregisterLiveElement(nodeId: string, element: HTMLElement): void {
    this.scheduler.unregister(nodeId, element);
    this.live.unregister(nodeId, element, this.deps.canvas);
    this.onDirty?.();
  }

  setLiveElementSlice(nodeId: string, uvRect: LiveDrawableUvRect): void {
    const deferUntilPaint = typeof this.deps.canvas.requestPaint === "function";
    if (this.disposed || !this.live.setPendingSlice(nodeId, uvRect, deferUntilPaint)) return;
    if (this.scheduler.canUpload(nodeId)) {
      this.scheduleCanvasPaint(true);
      this.onDirty?.();
    } else {
      this.scheduler.noteNeedsRefresh(nodeId, true);
    }
  }

  notifyLiveRepaint(nodeId: string): void {
    if (this.disposed || !this.live.markDirty(nodeId)) return;
    const entry = this.live.get(nodeId);
    const hasTexture = Boolean(entry?.texture && entry.bindGroup);
    if (!this.scheduler.canUpload(nodeId)) {
      this.scheduler.noteNeedsRefresh(nodeId, false);
      if (hasTexture) return;
    }
    if (this.scheduleCanvasPaint() && hasTexture) return;
    this.onDirty?.();
  }

  captureLiveSnapshot(nodeId: string): Promise<string | null> | null {
    if (this.disposed) return null;
    const entry = this.live.get(nodeId);
    if (!entry || !isFullUvRect(entry.uploadedUvRect) || !isFullUvRect(entry.pendingUvRect)) return null;
    if (entry.needsUpload && this.scheduler.canUpload(nodeId)) this.uploadSlotTexture(entry);
    if (!entry.texture || entry.texW < 1 || entry.texH < 1) return null;
    return captureGpuTextureDataUrl(this.deps.device, entry.texture, entry.texW, entry.texH);
  }

  rebindPipeline(pipeline: GpuPipelineLike): void {
    this.deps.pipeline = pipeline;
    this.live.rebindPipeline(this.deps.device, pipeline, this.deps.sampler);
  }

  private shouldReuseTexture(entry: LiveDrawableEntry): boolean {
    return (
      Boolean(entry.texture && entry.bindGroup) &&
      (entry.awaitingPaintForSlice || !this.scheduler.canUpload(entry.nodeId) || this.paintScheduled)
    );
  }

  resolve(desc: ImageAssetDescriptor, visibleUv?: LiveDrawableUvRect): ResolvedSlot | null {
    if (this.disposed || !desc.node_id) return null;
    const liveEntry = this.live.get(desc.node_id);
    if (!liveEntry?.ready) return null;
    if (this.shouldReuseTexture(liveEntry)) return this.toResolvedSlot(liveEntry, visibleUv, desc.data_url);
    if (!this.scheduler.canUpload(liveEntry.nodeId)) return null;
    if (this.uploadSlotTexture(liveEntry) && liveEntry.bindGroup) {
      return this.toResolvedSlot(liveEntry, visibleUv, desc.data_url);
    }
    return null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.deps.canvas.removeEventListener("paint", this.handlePaint);
    this.scheduler.dispose();
    this.live.dispose();
  }

  private toResolvedSlot(
    entry: LiveDrawableEntry,
    visibleUv?: LiveDrawableUvRect,
    snapshotUrl?: string | null,
  ): ResolvedSlot | null {
    if (isFullUvRect(entry.uploadedUvRect)) return { state: IMAGE_STATE_TEXTURE, bindGroup: entry.bindGroup };
    if (!visibleUv || uvRectCovers(entry.uploadedUvRect, visibleUv)) {
      return { state: IMAGE_STATE_TEXTURE, bindGroup: entry.bindGroup, uvRect: entry.uploadedUvRect };
    }
    if (entry.baseBindGroup) return { state: IMAGE_STATE_TEXTURE, bindGroup: entry.baseBindGroup };
    if (snapshotUrl && isSafeImageDataUrl(snapshotUrl)) return null;
    return { state: IMAGE_STATE_TEXTURE, bindGroup: entry.bindGroup, uvRect: entry.uploadedUvRect };
  }

  private uploadDirtyLiveEntries(): boolean {
    let uploaded = false;
    for (const entry of this.live.values()) {
      if (!entry.ready || !entry.needsUpload || entry.awaitingPaintForSlice) continue;
      if (!this.scheduler.canUpload(entry.nodeId)) continue;
      if (this.uploadSlotTexture(entry)) uploaded = true;
    }
    return uploaded;
  }

  private prepareSlotForSliceTransition(slot: LiveDrawableEntry, nextIsFull: boolean): void {
    if (nextIsFull) {
      slot.baseTexture?.destroy();
      slot.baseTexture = null;
      slot.baseBindGroup = null;
      return;
    }
    if (slot.texture && isFullUvRect(slot.uploadedUvRect)) {
      slot.baseTexture?.destroy();
      slot.baseTexture = slot.texture;
      slot.baseBindGroup = slot.bindGroup;
      slot.texture = null;
      slot.bindGroup = null;
      slot.texW = 0;
      slot.texH = 0;
    }
  }

  private ensureSlotTexture(slot: LiveDrawableEntry, w: number, h: number, nextIsFull: boolean): boolean {
    this.prepareSlotForSliceTransition(slot, nextIsFull);
    const sizeChanged = slot.texW !== w || slot.texH !== h || slot.texture === null;
    if (!sizeChanged) return false;
    slot.texture?.destroy();
    const texture = this.deps.device.createTexture({
      size: [w, h],
      format: "rgba8unorm",
      usage: TEX_USAGE_SAMPLED | TEX_USAGE_COPY_DST | TEX_USAGE_COPY_SRC | TEX_USAGE_RENDER_TARGET,
    });
    slot.texture = texture;
    slot.bindGroup = makeImageTextureBindGroup(this.deps.device, this.deps.pipeline, this.deps.sampler, texture);
    slot.texW = w;
    slot.texH = h;
    return true;
  }

  private readDefaultTexSize(element: HTMLElement): { w: number; h: number } | null {
    const sizeFn = this.deps.canvas.getElementImageDefaultSize;
    if (!sizeFn) return null;
    try {
      const defSize = sizeFn.call(this.deps.canvas, element);
      return this.clampValidTexSize(defSize.width, defSize.height);
    } catch {
      return null;
    }
  }

  private captureSlotImage(element: HTMLElement): ElementImageLike | null {
    const captureFn = this.deps.canvas.captureElementImage;
    if (!captureFn) return null;
    try {
      return captureFn.call(this.deps.canvas, element);
    } catch {
      return null;
    }
  }

  private clampValidTexSize(width: number, height: number): { w: number; h: number } | null {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return null;
    return { w: clampTexDim(width, this.deps.maxDim), h: clampTexDim(height, this.deps.maxDim) };
  }

  private resolveUploadSource(
    element: HTMLElement,
  ): { source: HTMLElement | ElementImageLike; size: { w: number; h: number }; close?: () => void } | null {
    if (typeof this.deps.canvas.getElementImageDefaultSize === "function") {
      const size = this.readDefaultTexSize(element);
      return size ? { source: element, size } : null;
    }
    const captured = this.captureSlotImage(element);
    if (!captured) return null;
    const size = this.clampValidTexSize(captured.width, captured.height);
    if (!size) {
      captured.close?.();
      return null;
    }
    return { source: captured, size, ...(captured.close ? { close: () => captured.close?.() } : {}) };
  }

  private uploadSlotTexture(slot: LiveDrawableEntry): boolean {
    const drawFn = this.deps.device.queue.drawElementImageToTexture;
    if (!drawFn) return false;
    if (slot.texture && !slot.needsUpload) return true;
    const resolved = this.resolveUploadSource(slot.element);
    if (!resolved) return slot.texture !== null && slot.bindGroup !== null;
    try {
      this.ensureSlotTexture(slot, resolved.size.w, resolved.size.h, isFullUvRect(slot.pendingUvRect));
      if (!slot.texture) return false;
      drawFn.call(this.deps.device.queue, { source: resolved.source }, { texture: slot.texture });
      slot.needsUpload = false;
      slot.uploadedUvRect = slot.pendingUvRect;
      slot.awaitingPaintForSlice = false;
      this.scheduler.noteUploaded(slot.nodeId);
      return true;
    } catch {
      return slot.texture !== null && slot.bindGroup !== null;
    } finally {
      resolved.close?.();
    }
  }
}
