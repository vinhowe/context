import { wrapBitmapImageSource } from "../media/hdr-image.ts";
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
  type TextureEntry,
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
  private readonly texSlotCache = new WeakMap<TextureEntry, ResolvedSlot>();
  private readonly fallbackSlots = new Map<number, ResolvedSlot>();
  private staging: StagingBuffers = createStagingBuffers(64 * IMAGE_FLOATS_PER_QUAD);
  private quadBindGroups: unknown[] = [];
  private uploadedQuadCount = 0;
  private visibleHdrCount = 0;
  private hasActiveAssets = false;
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
    const { maxCachedTextures, missingRetryCooldownMs, maxCachedBytes } = this.cfg;
    this.cache = new ImageTextureCache(maxCachedTextures, missingRetryCooldownMs, maxCachedBytes);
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
    this.fallbackSlots.clear();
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
  registerLiveWidgetElement = (id: string, el: HTMLElement, opts?: { waitForReady?: boolean }): void =>
    this.gpu.htmlInCanvas?.registerLiveElement(id, el, opts);
  setLiveWidgetReady = (id: string, ready: boolean): void => this.gpu.htmlInCanvas?.setLiveElementReady(id, ready);
  unregisterLiveWidgetElement = (id: string, el: HTMLElement): void =>
    this.gpu.htmlInCanvas?.unregisterLiveElement(id, el);
  setLiveWidgetSlice = (id: string, uv: LiveDrawableUvRect): void => this.gpu.htmlInCanvas?.setLiveElementSlice(id, uv);
  notifyLiveWidgetRepaint = (id: string): void => this.gpu.htmlInCanvas?.notifyLiveRepaint(id);
  setLiveWidgetsYielded = (yielded: boolean): void => this.gpu.htmlInCanvas?.setYielded(yielded);
  setLiveWidgetTier = (id: string, tier: DrawableActivityTier): void => this.gpu.htmlInCanvas?.setElementTier(id, tier);
  captureLiveWidgetSnapshot = (id: string): Promise<string | null> | null =>
    this.gpu.htmlInCanvas?.captureLiveSnapshot(id) ?? null;
  uploadLiveVideoFrame = (id: string, vf: VideoFrame, seq: number, uv?: LiveDrawableUvRect): void => {
    void this.gpu.liveFrames.uploadVideoFrame(id, vf, seq, uv);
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

    if (quadCount === 0 && frame.imageAssets.length === 0) {
      if (this.hasActiveAssets) this.clearEmptyFrameState();
      return;
    }
    this.hasActiveAssets = true;

    const hasWidgetHtml = this.refreshVisibleKeys(frame.imageAssets);
    if (quadCount > 0 && hasWidgetHtml) {
      collectVisibleQuadUvByTexId(frame.imageQuads, quadCount, frame, this.visibleUvByTexId);
    } else {
      this.visibleUvByTexId.clear();
    }
    this.slotByTexId.clear();
    for (const desc of frame.imageAssets) this.slotByTexId.set(desc.texture_id, this.resolveAsset(desc));
    if (quadCount === 0) {
      this.quadBindGroups.length = 0;
      return;
    }

    const prepared = prepareImageQuadSlots({
      quads: frame.imageQuads,
      quadCount,
      staging: this.staging,
      slotByTexId: this.slotByTexId,
      fallbackBindGroup: this.gpu.fallbackBindGroup,
      quadBindGroups: this.quadBindGroups,
    });
    this.quadBindGroups.length = quadCount;
    this.staging = prepared.staging;
    this.visibleHdrCount = prepared.visibleHdrCount;
    this.gpu.quadStore.upload(this.staging.f32.subarray(0, prepared.neededFloats));
  }

  private clearEmptyFrameState(): void {
    this.hasActiveAssets = false;
    this.visibleKeys.clear();
    this.visibleUvByTexId.clear();
    this.slotByTexId.clear();
    this.quadBindGroups.length = 0;
    this.prunePhotoUpgradeTimers();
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
    this.clearEmptyFrameState();
    this.desiredPhotoBucket.clear();
    this.inFlightPhotoUpgrade.clear();
    this.fallbackSlots.clear();
    disposeImagePassGpu(this.gpu);
    this.cache.dispose();
    this.statusReporter.clear();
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
    let slot = this.fallbackSlots.get(state);
    if (!slot) {
      slot = { state, bindGroup: this.gpu.fallbackBindGroup };
      this.fallbackSlots.set(state, slot);
    }
    return slot;
  }

  private textureSlot(entry: TextureEntry): ResolvedSlot {
    const cached = this.texSlotCache.get(entry);
    if (cached && cached.bindGroup === entry.bindGroup) return cached;
    const isHdr = Boolean(entry.isHdrReconstructed ?? entry.isHdrTexture);
    const slot: ResolvedSlot = {
      state: IMAGE_STATE_TEXTURE,
      bindGroup: entry.bindGroup,
      isHdr,
      lumaGrid: entry.lumaGrid,
    };
    this.texSlotCache.set(entry, slot);
    return slot;
  }

  private prunePhotoUpgradeTimers(): void {
    if (this.photoUpgradeTimers.size === 0) return;
    for (const [key, timer] of this.photoUpgradeTimers) {
      if (!this.visibleKeys.has(key)) {
        clearTimeout(timer);
        this.photoUpgradeTimers.delete(key);
      }
    }
  }

  private refreshVisibleKeys(assets: readonly ImageAssetDescriptor[]): boolean {
    this.visibleKeys.clear();
    let hasWidgetHtml = false;
    for (const desc of assets) {
      if (desc.kind === "widget_html") hasWidgetHtml = true;
      else if (desc.kind === "media_image" && desc.sha256) this.visibleKeys.add(`img:${desc.sha256}`);
      else if (desc.kind === "media_pdf_page" && desc.sha256 && desc.page_index !== undefined) {
        const latest = this.cache.latestPdfByPage.get(`pdf:${desc.sha256}:${desc.page_index}`);
        if (latest) this.visibleKeys.add(latest);
      }
    }
    this.cache.setVisibleKeys(this.visibleKeys);
    this.prunePhotoUpgradeTimers();
    return hasWidgetHtml;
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
    if (this.cfg.lodUpgradeDebounceMs === 0) return runUpgrade();
    if (this.photoUpgradeTimers.has(key)) return;
    this.photoUpgradeTimers.set(key, setTimeout(runUpgrade, this.cfg.lodUpgradeDebounceMs));
  }

  private reportLoaded(sha256: string, pageIndex?: number): void {
    if (this.mediaCtx.onAssetStatusChange) this.statusReporter.report(this.mediaCtx, { sha256, pageIndex }, "loaded");
  }

  private resolveMediaImage(desc: ImageAssetDescriptor): ResolvedSlot {
    if (!desc.sha256) return this.fallbackSlot(IMAGE_STATE_MISSING);
    const key = `img:${desc.sha256}`;
    const desiredBucket = selectPhotoLodBucket(desc.target_px_w, desc.target_px_h, this.maxDim);
    this.desiredPhotoBucket.set(key, Math.max(this.desiredPhotoBucket.get(key) ?? 0, desiredBucket));
    const hit = this.cache.touch(key);
    if (hit) {
      this.reportLoaded(desc.sha256);
      if (hit.reachedCeiling === false) {
        const upgradeBucket = upgradePhotoLodBucketIfNeeded({
          currentBucket: hit.lodBucket ?? this.maxDim,
          reachedCeiling: false,
          targetPxW: desc.target_px_w,
          targetPxH: desc.target_px_h,
          maxDim: this.maxDim,
        });
        if (upgradeBucket !== null) {
          this.desiredPhotoBucket.set(key, upgradeBucket);
          this.schedulePhotoUpgrade(key, desc.sha256, upgradeBucket);
        }
      }
      return this.textureSlot(hit);
    }
    const ref: MediaAssetRef = { sha256: desc.sha256 };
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
    const { sha256, page_index: pageIndex } = desc;
    if (!sha256 || pageIndex === undefined || pageIndex < 0) return this.fallbackSlot(IMAGE_STATE_MISSING);
    const bucket = computeBucketTargetSize(desc.target_px_w, desc.target_px_h, this.maxDim);
    const pageKey = `pdf:${sha256}:${pageIndex}`;
    const assetKey = `${pageKey}:${bucket.width}x${bucket.height}`;
    const exact = this.cache.touch(assetKey);
    if (exact) {
      this.reportLoaded(sha256, pageIndex);
      return this.textureSlot(exact);
    }
    const ref: MediaAssetRef = { sha256, pageIndex };
    const curStatus = this.cache.readStatus(assetKey, this.cfg.nowMs());
    if (!curStatus) {
      this.cache.beginPendingPdf(pageKey, assetKey);
      void fetchAndRasterizePdfPage(this.mediaLoaderDeps(), { assetKey, pageKey, sha256, pageIndex, bucket });
    }
    const prev = this.cache.touchLatestPdf(pageKey);
    if (prev) {
      this.statusReporter.report(this.mediaCtx, ref, "loaded");
      return this.textureSlot(prev);
    }
    const status = curStatus ?? "loading";
    this.statusReporter.report(this.mediaCtx, ref, toEngineMediaStatus(status));
    return this.fallbackSlot(stateToCode(status));
  }

  private snapshotCacheKey(desc: ImageAssetDescriptor): string | null {
    if (typeof desc.data_url_hash === "number" && desc.data_url_hash > 0) return `widget:h:${desc.data_url_hash}`;
    if (desc.data_url && isSafeImageDataUrl(desc.data_url))
      return `widget:${hashString64(desc.data_url)}:${desc.data_url.length}`;
    return null;
  }

  private resolveWidgetSnapshot(desc: ImageAssetDescriptor): ResolvedSlot {
    const key = this.snapshotCacheKey(desc);
    if (!key) return this.fallbackSlot(IMAGE_STATE_CORRUPT);
    const hit = this.cache.touch(key);
    if (hit) return this.textureSlot(hit);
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
      onCommitSource: (o: Omit<CommitImageSourceOpts, "pdfPageKey" | "isUpgrade">) =>
        this.commitImageSource({ ...o, isUpgrade }),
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
    const { maxDim, resizeBitmapImpl } = this.cfg;
    try {
      const entry = await this.gpu.paceUpload(() =>
        uploadGpuImageTexture({
          device: this.device,
          pipeline: this.gpu.pipeline,
          sampler: this.gpu.sampler,
          source,
          maxDim,
          targetMaxDim,
          resizeBitmapImpl,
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
