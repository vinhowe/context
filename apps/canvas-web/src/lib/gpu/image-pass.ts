import { computeBucketTargetSize } from "../media/pdf-rasterizer.ts";
import type { ImageAssetDescriptor } from "../wasm/types.ts";
import { isSafeImageDataUrl } from "../wasm/widget-types.ts";
import type { HtmlInCanvasPool, WidgetHtmlSource } from "./html-in-canvas.ts";
import {
  createStagingBuffers,
  ensureStagingBuffers,
  hashString64,
  type ImagePassOptions,
  ImageTextureCache,
  type MediaAssetRef,
  MediaStatusReporter,
  type ResolvedSlot,
  resolveImagePassConfig,
  type StagingBuffers,
  stateToCode,
  toEngineMediaStatus,
  uploadBitmapTexture,
} from "./image-assets.ts";
import { createImagePassGpuResources, decodeWidgetSnapshotBitmap, encodeImageQuadRuns } from "./image-pass-setup.ts";
import {
  IMAGE_FLOATS_PER_QUAD,
  IMAGE_STATE_CORRUPT,
  IMAGE_STATE_LOADING,
  IMAGE_STATE_MISSING,
  IMAGE_STATE_TEXTURE,
} from "./image-shader.ts";
import type { FrameView, MediaRenderContext } from "./types.ts";
import type { DynamicStorageBuffer } from "./webgpu-helpers.ts";
import type { GpuBufferLike, GpuDeviceLike, GpuPassLike, GpuPipelineLike, GpuTextureLike } from "./webgpu-types.ts";

export type { ImagePassOptions };

/** WebGPU `DRAW_OP_IMAGE` pass managing texture cache, PDF zoom upgrades, and run batching. */
export class ImagePass {
  private readonly device: GpuDeviceLike;
  private readonly pipeline: GpuPipelineLike;
  private readonly quadStore: DynamicStorageBuffer;
  private readonly sampler: unknown;
  private readonly fallbackTexture: GpuTextureLike;
  private readonly fallbackBindGroup: unknown;
  private readonly maxDim: number;
  private readonly cfg: ReturnType<typeof resolveImagePassConfig>;
  private readonly cache: ImageTextureCache;
  private readonly statusReporter = new MediaStatusReporter();
  private readonly slotByTexId = new Map<number, ResolvedSlot>();
  private staging: StagingBuffers = createStagingBuffers(64 * IMAGE_FLOATS_PER_QUAD);
  private quadBindGroups: unknown[] = [];
  private uploadedQuadCount = 0;
  private mediaCtx: MediaRenderContext;
  private htmlInCanvas: HtmlInCanvasPool | null = null;
  private frameIsDark = false;
  private disposed = false;

  constructor(
    device: GpuDeviceLike,
    format: string,
    uniformBuf: GpuBufferLike,
    options: ImagePassOptions & { canvas?: HTMLCanvasElement | undefined } = {},
  ) {
    this.device = device;
    const cfg = resolveImagePassConfig(device, options);
    this.cfg = cfg;
    this.maxDim = cfg.maxDim;
    this.cache = new ImageTextureCache(cfg.maxCachedTextures, cfg.missingRetryCooldownMs);
    this.mediaCtx = cfg.mediaCtx;

    const gpu = createImagePassGpuResources({
      device,
      format,
      uniformBuf,
      maxDim: this.maxDim,
      canvas: options.canvas,
    });
    this.pipeline = gpu.pipeline;
    this.quadStore = gpu.quadStore;
    this.sampler = gpu.sampler;
    this.fallbackTexture = gpu.fallbackTexture;
    this.fallbackBindGroup = gpu.fallbackBindGroup;
    this.htmlInCanvas = gpu.htmlInCanvas;
  }

  get supportsHtmlInCanvas(): boolean {
    return this.htmlInCanvas !== null;
  }

  setWidgetSources(sources: ReadonlyMap<string, WidgetHtmlSource>): void {
    this.htmlInCanvas?.syncSources(sources);
  }

  setMediaContext(ctx: MediaRenderContext): void {
    const scopeChanged = ctx.boardId !== this.mediaCtx.boardId || ctx.isGuest !== this.mediaCtx.isGuest;
    const cbChanged = ctx.onAssetStatusChange !== this.mediaCtx.onAssetStatusChange;
    this.mediaCtx = ctx;
    this.htmlInCanvas?.setOnDirty(ctx.onAssetReady);
    if (scopeChanged) this.cache.clearNonLoadingStatuses();
    if (scopeChanged || cbChanged) this.statusReporter.clear();
  }

  prepare(frame: FrameView): void {
    if (this.disposed) return;
    this.frameIsDark = frame.isDark;
    const quadCount = Math.floor(frame.imageQuads.length / IMAGE_FLOATS_PER_QUAD);
    this.uploadedQuadCount = quadCount;

    this.slotByTexId.clear();
    for (const desc of frame.imageAssets) this.slotByTexId.set(desc.texture_id, this.resolveAsset(desc));
    if (quadCount === 0) return;

    const neededFloats = quadCount * IMAGE_FLOATS_PER_QUAD;
    this.staging = ensureStagingBuffers(this.staging, neededFloats);
    this.staging.f32.set(frame.imageQuads.subarray(0, neededFloats), 0);

    for (let q = 0; q < quadCount; q++) {
      const base = q * IMAGE_FLOATS_PER_QUAD;
      const texId = (this.staging.u32[base + 11] ?? 0) & 0x007f_ffff;
      const origFlags = this.staging.u32[base + 10] ?? 0;
      const slot = this.resolveQuadSlot(texId, origFlags);
      this.staging.u32[base + 10] = (origFlags & ~0x3) | (slot.state & 0x3);
      this.quadBindGroups[q] = slot.state === IMAGE_STATE_TEXTURE ? slot.bindGroup : this.fallbackBindGroup;
    }
    this.quadStore.upload(this.staging.f32.subarray(0, neededFloats));
  }

  private resolveQuadSlot(texId: number, origFlags: number): ResolvedSlot {
    if (texId === 0) {
      return { state: origFlags & 0x3 || IMAGE_STATE_CORRUPT, bindGroup: this.fallbackBindGroup };
    }
    return this.slotByTexId.get(texId) ?? { state: IMAGE_STATE_MISSING, bindGroup: this.fallbackBindGroup };
  }

  encode(pass: GpuPassLike, start: number, count: number): void {
    if (this.disposed) return;
    const end = Math.min(this.uploadedQuadCount, start + count);
    if (start < 0 || start >= end) return;
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.quadStore.bindGroup);
    encodeImageQuadRuns(pass, { start, end }, this.quadBindGroups, this.fallbackBindGroup);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.quadStore.destroy();
    this.fallbackTexture.destroy();
    this.htmlInCanvas?.dispose();
    this.htmlInCanvas = null;
    this.cache.dispose();
    this.statusReporter.clear();
    this.slotByTexId.clear();
    this.quadBindGroups = [];
    if (this.cfg.ownsBlobCache) this.cfg.blobCache.dispose();
    if (this.cfg.ownsPdfRasterizer) this.cfg.pdfRasterizer.dispose();
  }

  private resolveAsset(desc: ImageAssetDescriptor): ResolvedSlot {
    if (desc.kind === "media_image") return this.resolveMediaImage(desc);
    if (desc.kind === "media_pdf_page") return this.resolvePdfPage(desc);
    if (desc.kind === "widget_html") return this.resolveWidgetHtml(desc);
    return this.resolveWidgetSnapshot(desc);
  }

  private resolveWidgetHtml(desc: ImageAssetDescriptor): ResolvedSlot {
    const live = this.htmlInCanvas?.resolve(desc, this.frameIsDark);
    if (live) return live;
    if (desc.data_url && isSafeImageDataUrl(desc.data_url)) return this.resolveWidgetSnapshot(desc);
    return { state: IMAGE_STATE_LOADING, bindGroup: this.fallbackBindGroup };
  }

  private resolveMediaImage(desc: ImageAssetDescriptor): ResolvedSlot {
    if (!desc.sha256) return { state: IMAGE_STATE_MISSING, bindGroup: this.fallbackBindGroup };
    const ref: MediaAssetRef = { sha256: desc.sha256 };
    const key = `img:${desc.sha256}`;
    const hit = this.cache.touch(key);
    if (hit) {
      this.statusReporter.report(this.mediaCtx, ref, "loaded");
      return { state: IMAGE_STATE_TEXTURE, bindGroup: hit.bindGroup };
    }
    const status = this.cache.readStatus(key, this.cfg.nowMs());
    if (status) {
      this.statusReporter.report(this.mediaCtx, ref, toEngineMediaStatus(status));
      return { state: stateToCode(status), bindGroup: this.fallbackBindGroup };
    }
    this.cache.setStatus(key, "loading");
    this.statusReporter.report(this.mediaCtx, ref, "loading");
    void this.loadImageBitmap(key, desc.sha256);
    return { state: IMAGE_STATE_LOADING, bindGroup: this.fallbackBindGroup };
  }

  private resolvePdfPage(desc: ImageAssetDescriptor): ResolvedSlot {
    if (!desc.sha256 || desc.page_index === undefined || desc.page_index < 0) {
      return { state: IMAGE_STATE_MISSING, bindGroup: this.fallbackBindGroup };
    }
    const ref: MediaAssetRef = { sha256: desc.sha256, pageIndex: desc.page_index };
    const bucket = computeBucketTargetSize(desc.target_px_w, desc.target_px_h, this.maxDim);
    const pageKey = `pdf:${desc.sha256}:${desc.page_index}`;
    const assetKey = `${pageKey}:${bucket.width}x${bucket.height}`;
    const exact = this.cache.touch(assetKey);
    if (exact) {
      this.statusReporter.report(this.mediaCtx, ref, "loaded");
      return { state: IMAGE_STATE_TEXTURE, bindGroup: exact.bindGroup };
    }

    const curStatus = this.cache.readStatus(assetKey, this.cfg.nowMs());
    if (!curStatus) {
      this.cache.beginPendingPdf(pageKey, assetKey);
      void this.loadPdfPageBitmap({ assetKey, pageKey, sha256: desc.sha256, pageIndex: desc.page_index, bucket });
    }
    const prev = this.cache.touchLatestPdf(pageKey);
    if (prev) {
      this.statusReporter.report(this.mediaCtx, ref, "loaded");
      return { state: IMAGE_STATE_TEXTURE, bindGroup: prev.bindGroup };
    }
    const status = curStatus ?? "loading";
    this.statusReporter.report(this.mediaCtx, ref, toEngineMediaStatus(status));
    return { state: stateToCode(status), bindGroup: this.fallbackBindGroup };
  }

  private resolveWidgetSnapshot(desc: ImageAssetDescriptor): ResolvedSlot {
    const url = desc.data_url;
    if (!url || !isSafeImageDataUrl(url)) return { state: IMAGE_STATE_CORRUPT, bindGroup: this.fallbackBindGroup };
    const key = `widget:${hashString64(url)}:${url.length}`;
    const hit = this.cache.touch(key);
    if (hit) return { state: IMAGE_STATE_TEXTURE, bindGroup: hit.bindGroup };
    const status = this.cache.statusByKey.get(key);
    if (status) return { state: stateToCode(status), bindGroup: this.fallbackBindGroup };
    this.cache.statusByKey.set(key, "loading");
    void this.loadWidgetBitmap(key, url);
    return { state: IMAGE_STATE_LOADING, bindGroup: this.fallbackBindGroup };
  }

  private guestBoardParam(): string | undefined {
    return this.mediaCtx.isGuest ? this.mediaCtx.boardId : undefined;
  }

  private async loadImageBitmap(key: string, sha256: string): Promise<void> {
    const ref: MediaAssetRef = { sha256 };
    const res = await this.cfg.blobCache.getImageBitmap(sha256, this.guestBoardParam());
    if (this.disposed) {
      if (res.status === "loaded") res.bitmap.close();
      return;
    }
    if (res.status !== "loaded") {
      this.markTerminalStatus(key, res.status, ref);
      return;
    }
    await this.commitBitmap({ key, bitmap: res.bitmap, ref });
  }

  private async loadWidgetBitmap(key: string, dataUrl: string): Promise<void> {
    const bitmap = await decodeWidgetSnapshotBitmap(dataUrl, this.cfg.createBitmapImpl);
    if (!bitmap) this.markTerminalStatus(key, "corrupt");
    else await this.commitBitmap({ key, bitmap });
  }

  private async loadPdfPageBitmap(args: {
    assetKey: string;
    pageKey: string;
    sha256: string;
    pageIndex: number;
    bucket: { width: number; height: number };
  }): Promise<void> {
    const ref: MediaAssetRef = { sha256: args.sha256, pageIndex: args.pageIndex };
    const res = await this.cfg.blobCache.getBlobBytes(args.sha256, this.guestBoardParam());
    if (this.disposed || !this.cache.isPendingPdf(args.pageKey, args.assetKey)) return;
    if (res.status !== "loaded" || res.mime !== "application/pdf") {
      this.cache.clearPendingPdf(args.pageKey, args.assetKey);
      this.markTerminalStatus(args.assetKey, res.status === "loaded" ? "corrupt" : res.status, ref);
      return;
    }
    this.cfg.pdfRasterizer.requestPageBitmap({
      key: args.pageKey,
      bytes: res.bytes,
      pageIndex: args.pageIndex,
      targetPxW: args.bucket.width,
      targetPxH: args.bucket.height,
      onReady: (bitmap) => {
        this.cache.clearPendingPdf(args.pageKey, args.assetKey);
        void this.commitBitmap({ key: args.assetKey, bitmap, pdfPageKey: args.pageKey, ref });
      },
      onError: () => {
        this.cache.clearPendingPdf(args.pageKey, args.assetKey);
        this.markTerminalStatus(args.assetKey, "corrupt", ref);
      },
    });
  }

  private markTerminalStatus(key: string, status: "missing" | "corrupt", ref?: MediaAssetRef): void {
    if (this.disposed) return;
    this.cache.setStatus(key, status, this.cfg.nowMs());
    this.statusReporter.report(this.mediaCtx, ref, toEngineMediaStatus(status));
    this.mediaCtx.onAssetReady?.();
  }

  private async commitBitmap(opts: {
    key: string;
    bitmap: ImageBitmap;
    pdfPageKey?: string;
    ref?: MediaAssetRef;
  }): Promise<void> {
    if (this.disposed || opts.bitmap.width <= 0 || opts.bitmap.height <= 0) {
      opts.bitmap.close();
      if (!this.disposed) this.markTerminalStatus(opts.key, "corrupt", opts.ref);
      return;
    }
    try {
      const entry = await uploadBitmapTexture({
        device: this.device,
        pipeline: this.pipeline,
        sampler: this.sampler,
        bitmap: opts.bitmap,
        maxDim: this.maxDim,
        resizeBitmapImpl: this.cfg.resizeBitmapImpl,
        isDisposed: () => this.disposed,
      });
      if (!entry) return;
      this.cache.store(opts.key, entry, opts.pdfPageKey);
      this.statusReporter.report(this.mediaCtx, opts.ref, "loaded");
      this.mediaCtx.onAssetReady?.();
    } catch {
      opts.bitmap.close();
      this.markTerminalStatus(opts.key, "corrupt", opts.ref);
    }
  }
}
