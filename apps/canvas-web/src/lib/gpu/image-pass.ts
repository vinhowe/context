import { type GpuImageSource, wrapBitmapImageSource } from "../media/hdr-image.ts";
import { computeBucketTargetSize } from "../media/pdf-rasterizer.ts";
import type { ImageAssetDescriptor } from "../wasm/types.ts";
import { isSafeImageDataUrl } from "../wasm/widget-types.ts";
import { sampleLumaGrid } from "./luma-grid.ts";
import {
  createStagingBuffers,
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
  type CommitImageSourceOpts,
  createImagePassGpuResources,
  decodeWidgetSnapshotBitmap,
  encodeImageQuadRuns,
  fetchAndCommitMediaImage,
  fetchAndRasterizePdfPage,
  type ImagePassGpuResources,
  uploadGpuImageTexture,
} from "./image-pass-setup.ts";
import {
  IMAGE_FLOATS_PER_QUAD,
  IMAGE_STATE_CORRUPT,
  IMAGE_STATE_LOADING,
  IMAGE_STATE_MISSING,
  IMAGE_STATE_TEXTURE,
} from "./image-shader.ts";
import type { DrawableActivityTier } from "./live-drawable-scheduler.ts";
import { collectVisibleQuadUvByTexId, type LiveDrawableUvRect } from "./live-drawable-slice.ts";
import type { LiveTextureSlot } from "./live-luma-probe.ts";
import { selectPhotoLodBucket, upgradePhotoLodBucketIfNeeded } from "./photo-lod.ts";
import type { FrameView, MediaRenderContext } from "./types.ts";
import { isLinearSurfaceFormat } from "./webgpu-helpers.ts";
import { disposeImagePassGpu, prepareImageQuadSlots, rebindImagePassFormat } from "./webgpu-pipelines.ts";
import type { GpuBufferLike, GpuDeviceLike, GpuPassLike } from "./webgpu-types.ts";

export type { ImagePassOptions };

/** WebGPU `DRAW_OP_IMAGE` pass managing texture cache, PDF zoom upgrades, and run batching. */
export class ImagePass {
  private readonly device: GpuDeviceLike;
  private readonly gpu: ImagePassGpuResources;
  private readonly maxDim: number;
  private readonly hdrCapable: boolean;
  private format: string;
  private readonly cfg: ReturnType<typeof resolveImagePassConfig>;
  private readonly cache: ImageTextureCache;
  private readonly statusReporter = new MediaStatusReporter();
  private readonly slotByTexId = new Map<number, ResolvedSlot>();
  private readonly visibleUvByTexId = new Map<number, LiveDrawableUvRect>();
  private readonly visibleKeys = new Set<string>();
  private readonly desiredPhotoBucket = new Map<string, number>();
  private readonly inFlightPhotoUpgrade = new Map<string, number>();
  private readonly photoUpgradeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private staging: StagingBuffers = createStagingBuffers(64 * IMAGE_FLOATS_PER_QUAD);
  private quadBindGroups: unknown[] = [];
  private uploadedQuadCount = 0;
  private visibleHdrCount = 0;
  private mediaCtx: MediaRenderContext;
  private hdrHeadroom: number;
  private disposed = false;

  constructor(
    device: GpuDeviceLike,
    format: string,
    uniformBuf: GpuBufferLike,
    options: ImagePassOptions & { canvas?: HTMLCanvasElement | undefined } = {},
  ) {
    this.device = device;
    this.format = format;
    this.hdrCapable = options.hdrCapable ?? isLinearSurfaceFormat(format);
    this.hdrHeadroom = options.hdrHeadroom ?? (this.hdrCapable ? 3.5 : 1.0);
    this.cfg = resolveImagePassConfig(device, options);
    this.maxDim = this.cfg.maxDim;
    this.cache = new ImageTextureCache(
      this.cfg.maxCachedTextures,
      this.cfg.missingRetryCooldownMs,
      this.cfg.maxCachedBytes,
    );
    this.mediaCtx = this.cfg.mediaCtx;
    this.gpu = createImagePassGpuResources({
      device,
      format,
      uniformBuf,
      maxDim: this.maxDim,
      canvas: options.canvas,
      hdrCapable: this.hdrCapable,
    });
  }

  get hasVisibleHdr(): boolean {
    return this.visibleHdrCount > 0;
  }

  setTargetFormat(format: string): void {
    if (this.disposed || this.format === format) return;
    this.format = format;
    rebindImagePassFormat(this.device, this.gpu, this.cache, format);
  }

  setHdrHeadroom(headroom: number): void {
    const clamped = Math.max(1.0, headroom);
    if (Math.abs(clamped - this.hdrHeadroom) < 0.05) return;
    this.hdrHeadroom = clamped;
    if (this.cache.evictHdrReconstructed()) this.mediaCtx.onAssetReady?.();
  }

  get supportsHtmlInCanvas(): boolean {
    return this.gpu.htmlInCanvas !== null;
  }
  get liveHtmlInCanvasCount(): number {
    return this.gpu.htmlInCanvas?.liveCount ?? 0;
  }
  registerLiveWidgetElement = (nodeId: string, element: HTMLElement, opts?: { waitForReady?: boolean }): void =>
    this.gpu.htmlInCanvas?.registerLiveElement(nodeId, element, opts);
  setLiveWidgetReady = (nodeId: string, ready: boolean): void =>
    this.gpu.htmlInCanvas?.setLiveElementReady(nodeId, ready);
  unregisterLiveWidgetElement = (nodeId: string, element: HTMLElement): void =>
    this.gpu.htmlInCanvas?.unregisterLiveElement(nodeId, element);
  setLiveWidgetSlice = (nodeId: string, uvRect: LiveDrawableUvRect): void =>
    this.gpu.htmlInCanvas?.setLiveElementSlice(nodeId, uvRect);
  notifyLiveWidgetRepaint = (nodeId: string): void => this.gpu.htmlInCanvas?.notifyLiveRepaint(nodeId);
  setLiveWidgetsYielded = (yielded: boolean): void => this.gpu.htmlInCanvas?.setYielded(yielded);
  setLiveWidgetTier = (nodeId: string, tier: DrawableActivityTier): void =>
    this.gpu.htmlInCanvas?.setElementTier(nodeId, tier);
  captureLiveWidgetSnapshot = (nodeId: string): Promise<string | null> | null =>
    this.gpu.htmlInCanvas?.captureLiveSnapshot(nodeId) ?? null;
  uploadLiveVideoFrame = (id: string, vf: VideoFrame, seq: number, uvRect?: LiveDrawableUvRect): void => {
    this.gpu.liveFrames.uploadVideoFrame(id, vf, seq, uvRect);
  };
  evictLiveFrame = (id: string): void => this.gpu.liveFrames.evict(id);
  retainLiveFrames = (activeIds: ReadonlySet<string>): void => this.gpu.liveFrames.retainOnly(activeIds);
  liveFrameStats = () => this.gpu.liveFrames.stats();

  setMediaContext(ctx: MediaRenderContext): void {
    const scopeChanged = ctx.boardId !== this.mediaCtx.boardId || ctx.isGuest !== this.mediaCtx.isGuest;
    const cbChanged = ctx.onAssetStatusChange !== this.mediaCtx.onAssetStatusChange;
    this.mediaCtx = ctx;
    this.gpu.htmlInCanvas?.setOnDirty(ctx.onAssetReady);
    this.gpu.liveFrames.setOnDirty(ctx.onAssetReady);
    if (scopeChanged) this.cache.clearNonLoadingStatuses();
    if (scopeChanged || cbChanged) this.statusReporter.clear();
  }

  prepare(frame: FrameView): void {
    if (this.disposed) return;
    const quadCount = Math.floor(frame.imageQuads.length / IMAGE_FLOATS_PER_QUAD);
    this.uploadedQuadCount = quadCount;
    this.visibleHdrCount = 0;

    this.refreshVisibleKeys(frame.imageAssets);
    if (quadCount > 0 && frame.imageAssets.some((d) => d.kind === "widget_html")) {
      collectVisibleQuadUvByTexId(frame.imageQuads, quadCount, frame, this.visibleUvByTexId);
    } else {
      this.visibleUvByTexId.clear();
    }
    this.slotByTexId.clear();
    for (const desc of frame.imageAssets) this.slotByTexId.set(desc.texture_id, this.resolveAsset(desc));
    if (quadCount === 0) return;

    const prepared = prepareImageQuadSlots({
      quads: frame.imageQuads,
      quadCount,
      staging: this.staging,
      slotByTexId: this.slotByTexId,
      fallbackBindGroup: this.gpu.fallbackBindGroup,
      quadBindGroups: this.quadBindGroups,
    });
    this.staging = prepared.staging;
    this.visibleHdrCount = prepared.visibleHdrCount;
    this.gpu.quadStore.upload(this.staging.f32.subarray(0, prepared.neededFloats));
  }

  sampleLumaAt(texId: number, u: number, v: number): number | null {
    const grid = this.slotByTexId.get(texId)?.lumaGrid;
    return grid ? sampleLumaGrid(grid, u, v) : null;
  }

  getLiveTextureSlot(texId: number): LiveTextureSlot | null {
    const slot = this.slotByTexId.get(texId);
    return slot?.liveTexture ? { texture: slot.liveTexture, uvRect: slot.uvRect } : null;
  }

  encode(pass: GpuPassLike, start: number, count: number): void {
    if (this.disposed) return;
    const end = Math.min(this.uploadedQuadCount, start + count);
    if (start < 0 || start >= end) return;
    pass.setPipeline(this.gpu.pipeline);
    pass.setBindGroup(0, this.gpu.quadStore.bindGroup);
    encodeImageQuadRuns(pass, { start, end }, this.quadBindGroups, this.gpu.fallbackBindGroup);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const timer of this.photoUpgradeTimers.values()) clearTimeout(timer);
    this.photoUpgradeTimers.clear();
    this.desiredPhotoBucket.clear();
    this.inFlightPhotoUpgrade.clear();
    this.visibleKeys.clear();
    disposeImagePassGpu(this.gpu);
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

  private hasDescriptorSnapshot(desc: ImageAssetDescriptor): boolean {
    return (desc.data_url_hash ?? 0) > 0 || Boolean(desc.data_url && isSafeImageDataUrl(desc.data_url));
  }

  private resolveWidgetHtml(desc: ImageAssetDescriptor): ResolvedSlot {
    const visibleUv = this.visibleUvByTexId.get(desc.texture_id);
    const hasSafeSnap = this.hasDescriptorSnapshot(desc);
    const slot =
      this.gpu.liveFrames.resolve(desc.node_id, visibleUv, !hasSafeSnap) ??
      this.gpu.htmlInCanvas?.resolve(desc, visibleUv, hasSafeSnap);
    if (slot) {
      if (!slot.lumaGrid && hasSafeSnap) {
        const snap = this.resolveWidgetSnapshot(desc);
        if (snap.lumaGrid) return { ...slot, lumaGrid: snap.lumaGrid };
      }
      return slot;
    }
    return hasSafeSnap ? this.resolveWidgetSnapshot(desc) : this.fallbackSlot(IMAGE_STATE_LOADING);
  }

  private fallbackSlot(state: number): ResolvedSlot {
    return { state, bindGroup: this.gpu.fallbackBindGroup };
  }

  private refreshVisibleKeys(assets: readonly ImageAssetDescriptor[]): void {
    this.visibleKeys.clear();
    for (const desc of assets) {
      if (desc.kind === "media_image" && desc.sha256) this.visibleKeys.add(`img:${desc.sha256}`);
      else if (desc.kind === "media_pdf_page" && desc.sha256 && desc.page_index !== undefined) {
        const latest = this.cache.latestPdfByPage.get(`pdf:${desc.sha256}:${desc.page_index}`);
        if (latest) this.visibleKeys.add(latest);
      }
    }
    this.cache.setVisibleKeys(this.visibleKeys);
    for (const [key, timer] of this.photoUpgradeTimers) {
      if (!this.visibleKeys.has(key)) {
        clearTimeout(timer);
        this.photoUpgradeTimers.delete(key);
      }
    }
  }

  private schedulePhotoUpgrade(key: string, sha256: string, targetBucket: number): void {
    if ((this.inFlightPhotoUpgrade.get(key) ?? 0) >= targetBucket) return;
    const runUpgrade = () => {
      this.photoUpgradeTimers.delete(key);
      if (this.disposed || !this.visibleKeys.has(key)) return;
      const cur = this.cache.texByKey.get(key);
      const desired = this.desiredPhotoBucket.get(key) ?? targetBucket;
      if (!cur || cur.reachedCeiling || desired <= (cur.lodBucket ?? this.maxDim)) return;
      if ((this.inFlightPhotoUpgrade.get(key) ?? 0) >= desired) return;
      this.inFlightPhotoUpgrade.set(key, desired);
      void fetchAndCommitMediaImage(this.mediaLoaderDeps(true), key, sha256, desired).finally(() => {
        if (this.inFlightPhotoUpgrade.get(key) === desired) this.inFlightPhotoUpgrade.delete(key);
      });
    };
    if (this.cfg.lodUpgradeDebounceMs === 0) {
      runUpgrade();
      return;
    }
    if (this.photoUpgradeTimers.has(key)) return;
    this.photoUpgradeTimers.set(key, setTimeout(runUpgrade, this.cfg.lodUpgradeDebounceMs));
  }

  private resolveMediaImage(desc: ImageAssetDescriptor): ResolvedSlot {
    if (!desc.sha256) return this.fallbackSlot(IMAGE_STATE_MISSING);
    const ref: MediaAssetRef = { sha256: desc.sha256 };
    const key = `img:${desc.sha256}`;
    const desiredBucket = selectPhotoLodBucket(desc.target_px_w, desc.target_px_h, this.maxDim);
    this.desiredPhotoBucket.set(key, Math.max(this.desiredPhotoBucket.get(key) ?? 0, desiredBucket));
    const hit = this.cache.touch(key);
    if (hit) {
      this.statusReporter.report(this.mediaCtx, ref, "loaded");
      const upgradeBucket = upgradePhotoLodBucketIfNeeded({
        currentBucket: hit.lodBucket ?? this.maxDim,
        reachedCeiling: hit.reachedCeiling ?? true,
        targetPxW: desc.target_px_w,
        targetPxH: desc.target_px_h,
        maxDim: this.maxDim,
      });
      if (upgradeBucket !== null) {
        this.desiredPhotoBucket.set(key, upgradeBucket);
        this.schedulePhotoUpgrade(key, desc.sha256, upgradeBucket);
      }
      const isHdr = Boolean(hit.isHdrReconstructed ?? hit.isHdrTexture);
      return { state: IMAGE_STATE_TEXTURE, bindGroup: hit.bindGroup, isHdr, lumaGrid: hit.lumaGrid };
    }
    const status = this.cache.readStatus(key, this.cfg.nowMs());
    if (status) {
      this.statusReporter.report(this.mediaCtx, ref, toEngineMediaStatus(status));
      return this.fallbackSlot(stateToCode(status));
    }
    this.cache.setStatus(key, "loading");
    this.statusReporter.report(this.mediaCtx, ref, "loading");
    void fetchAndCommitMediaImage(this.mediaLoaderDeps(false), key, desc.sha256, desiredBucket);
    return this.fallbackSlot(IMAGE_STATE_LOADING);
  }

  private resolvePdfPage(desc: ImageAssetDescriptor): ResolvedSlot {
    if (!desc.sha256 || desc.page_index === undefined || desc.page_index < 0) {
      return this.fallbackSlot(IMAGE_STATE_MISSING);
    }
    const ref: MediaAssetRef = { sha256: desc.sha256, pageIndex: desc.page_index };
    const bucket = computeBucketTargetSize(desc.target_px_w, desc.target_px_h, this.maxDim);
    const pageKey = `pdf:${desc.sha256}:${desc.page_index}`;
    const assetKey = `${pageKey}:${bucket.width}x${bucket.height}`;
    const exact = this.cache.touch(assetKey);
    if (exact) {
      this.statusReporter.report(this.mediaCtx, ref, "loaded");
      return { state: IMAGE_STATE_TEXTURE, bindGroup: exact.bindGroup, lumaGrid: exact.lumaGrid };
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
      return { state: IMAGE_STATE_TEXTURE, bindGroup: prev.bindGroup, lumaGrid: prev.lumaGrid };
    }
    const status = curStatus ?? "loading";
    this.statusReporter.report(this.mediaCtx, ref, toEngineMediaStatus(status));
    return this.fallbackSlot(stateToCode(status));
  }

  private snapshotCacheKey(desc: ImageAssetDescriptor): string | null {
    if (typeof desc.data_url_hash === "number" && desc.data_url_hash > 0) return `widget:h:${desc.data_url_hash}`;
    if (desc.data_url && isSafeImageDataUrl(desc.data_url)) {
      return `widget:${hashString64(desc.data_url)}:${desc.data_url.length}`;
    }
    return null;
  }

  private resolveWidgetSnapshot(desc: ImageAssetDescriptor): ResolvedSlot {
    const key = this.snapshotCacheKey(desc);
    if (!key) return this.fallbackSlot(IMAGE_STATE_CORRUPT);
    const hit = this.cache.touch(key);
    if (hit) return { state: IMAGE_STATE_TEXTURE, bindGroup: hit.bindGroup, lumaGrid: hit.lumaGrid };
    const status = this.cache.statusByKey.get(key);
    if (status) return this.fallbackSlot(stateToCode(status));
    const url = desc.data_url ?? this.mediaCtx.getImageAssetDataUrl?.(desc.texture_id) ?? null;
    if (!url || !isSafeImageDataUrl(url)) {
      if (this.mediaCtx.getImageAssetDataUrl) this.cache.statusByKey.set(key, "corrupt");
      return this.fallbackSlot(IMAGE_STATE_CORRUPT);
    }
    this.cache.statusByKey.set(key, "loading");
    void decodeWidgetSnapshotBitmap(url, this.cfg.createBitmapImpl).then((bitmap) =>
      bitmap
        ? this.commitImageSource({ key, source: wrapBitmapImageSource(bitmap), isHdrOrWide: false })
        : this.markTerminalStatus(key, "corrupt"),
    );
    return this.fallbackSlot(IMAGE_STATE_LOADING);
  }

  private mediaLoaderDeps(isUpgrade = false) {
    return {
      cfg: this.cfg,
      cache: this.cache,
      isLinear: this.hdrCapable,
      guestBoardParam: this.mediaCtx.isGuest ? this.mediaCtx.boardId : undefined,
      isDisposed: () => this.disposed,
      onCommit: (o: { key: string; bitmap: ImageBitmap; pdfPageKey?: string; ref?: MediaAssetRef }) =>
        this.commitImageSource({ ...o, source: wrapBitmapImageSource(o.bitmap), isHdrOrWide: false, isUpgrade }),
      onCommitSource: (o: {
        key: string;
        source: GpuImageSource;
        isHdrOrWide: boolean;
        ref?: MediaAssetRef;
        targetMaxDim?: number | undefined;
      }) => this.commitImageSource({ ...o, isUpgrade }),
      onTerminal: (k: string, s: "missing" | "corrupt", r: MediaAssetRef) => {
        if (!isUpgrade) this.markTerminalStatus(k, s, r);
      },
    };
  }

  private markTerminalStatus(key: string, status: "missing" | "corrupt", ref?: MediaAssetRef): void {
    if (this.disposed) return;
    this.cache.setStatus(key, status, this.cfg.nowMs());
    this.statusReporter.report(this.mediaCtx, ref, toEngineMediaStatus(status));
    this.mediaCtx.onAssetReady?.();
  }

  private async commitImageSource(opts: CommitImageSourceOpts): Promise<void> {
    const { key, source, isHdrOrWide, pdfPageKey, ref, targetMaxDim, isUpgrade } = opts;
    if (this.disposed || source.width <= 0 || source.height <= 0) {
      source.release();
      if (!this.disposed && !isUpgrade) this.markTerminalStatus(key, "corrupt", ref);
      return;
    }
    try {
      const entry = await this.gpu.paceUpload(() =>
        uploadGpuImageTexture({
          device: this.device,
          pipeline: this.gpu.pipeline,
          sampler: this.gpu.sampler,
          source,
          maxDim: this.maxDim,
          targetMaxDim,
          resizeBitmapImpl: this.cfg.resizeBitmapImpl,
          isDisposed: () => this.disposed,
          isLinear: this.hdrCapable,
          isHdrOrWide,
          mipmapGen: this.gpu.mipmapGen,
          hdrReconstructor: this.gpu.hdrReconstructor,
          hdrHeadroom: this.hdrHeadroom,
        }),
      );
      if (!entry) return;
      this.cache.store(key, entry, pdfPageKey);
      this.statusReporter.report(this.mediaCtx, ref, "loaded");
      this.mediaCtx.onAssetReady?.();
    } catch {
      source.release();
      if (!isUpgrade) this.markTerminalStatus(key, "corrupt", ref);
    }
  }
}
