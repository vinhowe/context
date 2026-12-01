import { type GpuImageSource, wrapBitmapImageSource } from "../media/hdr-image.ts";
import { computeBucketTargetSize } from "../media/pdf-rasterizer.ts";
import type { LiveAppFrameBitmap } from "../live-frames.ts";
import type { ImageAssetDescriptor } from "../wasm/types.ts";
import { isSafeImageDataUrl } from "../wasm/widget-types.ts";
import type { HtmlInCanvasPool, WidgetHtmlSource } from "./html-in-canvas.ts";
import type { LiveFrameTexturePool } from "./live-frame-pool.ts";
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
} from "./image-assets.ts";
import {
  createImagePassGpuResources,
  decodeWidgetSnapshotBitmap,
  encodeImageQuadRuns,
  fetchAndCommitMediaImage,
  fetchAndRasterizePdfPage,
  uploadGpuImageTexture,
} from "./image-pass-setup.ts";
import {
  IMAGE_FLOATS_PER_QUAD,
  IMAGE_STATE_CORRUPT,
  IMAGE_STATE_LOADING,
  IMAGE_STATE_MISSING,
  IMAGE_STATE_TEXTURE,
} from "./image-shader.ts";
import type { FrameView, MediaRenderContext } from "./types.ts";
import { type DynamicStorageBuffer, isLinearSurfaceFormat } from "./webgpu-helpers.ts";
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
  private readonly isLinear: boolean;
  private readonly cfg: ReturnType<typeof resolveImagePassConfig>;
  private readonly cache: ImageTextureCache;
  private readonly statusReporter = new MediaStatusReporter();
  private readonly slotByTexId = new Map<number, ResolvedSlot>();
  private staging: StagingBuffers = createStagingBuffers(64 * IMAGE_FLOATS_PER_QUAD);
  private quadBindGroups: unknown[] = [];
  private uploadedQuadCount = 0;
  private mediaCtx: MediaRenderContext;
  private htmlInCanvas: HtmlInCanvasPool | null = null;
  private readonly liveFrames: LiveFrameTexturePool;
  private frameIsDark = false;
  private disposed = false;

  constructor(
    device: GpuDeviceLike,
    format: string,
    uniformBuf: GpuBufferLike,
    options: ImagePassOptions & { canvas?: HTMLCanvasElement | undefined } = {},
  ) {
    this.device = device;
    this.isLinear = isLinearSurfaceFormat(format);
    this.cfg = resolveImagePassConfig(device, options);
    this.maxDim = this.cfg.maxDim;
    this.cache = new ImageTextureCache(this.cfg.maxCachedTextures, this.cfg.missingRetryCooldownMs);
    this.mediaCtx = this.cfg.mediaCtx;
    const gpu = createImagePassGpuResources({
      device,
      format,
      uniformBuf,
      maxDim: this.maxDim,
      canvas: options.canvas,
    });
    ({
      pipeline: this.pipeline,
      quadStore: this.quadStore,
      sampler: this.sampler,
      fallbackTexture: this.fallbackTexture,
      fallbackBindGroup: this.fallbackBindGroup,
      htmlInCanvas: this.htmlInCanvas,
      liveFrames: this.liveFrames,
    } = gpu);
  }

  get supportsHtmlInCanvas(): boolean {
    return this.htmlInCanvas !== null;
  }
  setWidgetSources(sources: ReadonlyMap<string, WidgetHtmlSource>): void {
    this.htmlInCanvas?.syncSources(sources);
  }
  uploadLiveFrame(frame: LiveAppFrameBitmap): void {
    this.liveFrames.uploadFrame(frame);
  }
  retainLiveFrames(activeIds: ReadonlySet<string>): void {
    this.liveFrames.retainOnly(activeIds);
  }

  setMediaContext(ctx: MediaRenderContext): void {
    const scopeChanged = ctx.boardId !== this.mediaCtx.boardId || ctx.isGuest !== this.mediaCtx.isGuest;
    const cbChanged = ctx.onAssetStatusChange !== this.mediaCtx.onAssetStatusChange;
    this.mediaCtx = ctx;
    this.htmlInCanvas?.setOnDirty(ctx.onAssetReady);
    this.liveFrames.setOnDirty(ctx.onAssetReady);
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
    this.liveFrames.dispose();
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
    const electronFrame = this.liveFrames.resolve(desc.node_id);
    if (electronFrame) return electronFrame;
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
    void fetchAndCommitMediaImage(this.mediaLoaderDeps(), key, desc.sha256);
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
      void fetchAndRasterizePdfPage(this.mediaLoaderDeps(), {
        assetKey,
        pageKey,
        sha256: desc.sha256,
        pageIndex: desc.page_index,
        bucket,
      });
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

  private async loadWidgetBitmap(key: string, dataUrl: string): Promise<void> {
    const bitmap = await decodeWidgetSnapshotBitmap(dataUrl, this.cfg.createBitmapImpl);
    if (!bitmap) this.markTerminalStatus(key, "corrupt");
    else await this.commitImageSource({ key, source: wrapBitmapImageSource(bitmap), isHdrOrWide: false });
  }

  private mediaLoaderDeps() {
    return {
      cfg: this.cfg,
      cache: this.cache,
      isLinear: this.isLinear,
      guestBoardParam: this.mediaCtx.isGuest ? this.mediaCtx.boardId : undefined,
      isDisposed: () => this.disposed,
      onCommit: (o: { key: string; bitmap: ImageBitmap; pdfPageKey?: string; ref?: MediaAssetRef }) =>
        this.commitImageSource({ ...o, source: wrapBitmapImageSource(o.bitmap), isHdrOrWide: false }),
      onCommitSource: (o: { key: string; source: GpuImageSource; isHdrOrWide: boolean; ref?: MediaAssetRef }) =>
        this.commitImageSource(o),
      onTerminal: (k: string, s: "missing" | "corrupt", r: MediaAssetRef) => this.markTerminalStatus(k, s, r),
    };
  }

  private markTerminalStatus(key: string, status: "missing" | "corrupt", ref?: MediaAssetRef): void {
    if (this.disposed) return;
    this.cache.setStatus(key, status, this.cfg.nowMs());
    this.statusReporter.report(this.mediaCtx, ref, toEngineMediaStatus(status));
    this.mediaCtx.onAssetReady?.();
  }

  private async commitImageSource(opts: {
    key: string;
    source: GpuImageSource;
    isHdrOrWide: boolean;
    pdfPageKey?: string | undefined;
    ref?: MediaAssetRef | undefined;
  }): Promise<void> {
    const { key, source, isHdrOrWide, pdfPageKey, ref } = opts;
    if (this.disposed || source.width <= 0 || source.height <= 0) {
      source.release();
      if (!this.disposed) this.markTerminalStatus(key, "corrupt", ref);
      return;
    }
    try {
      const entry = await uploadGpuImageTexture({
        device: this.device,
        pipeline: this.pipeline,
        sampler: this.sampler,
        source,
        maxDim: this.maxDim,
        resizeBitmapImpl: this.cfg.resizeBitmapImpl,
        isDisposed: () => this.disposed,
        isLinear: this.isLinear,
        isHdrOrWide,
      });
      if (!entry) return;
      this.cache.store(key, entry, pdfPageKey);
      this.statusReporter.report(this.mediaCtx, ref, "loaded");
      this.mediaCtx.onAssetReady?.();
    } catch {
      source.release();
      this.markTerminalStatus(key, "corrupt", ref);
    }
  }
}
