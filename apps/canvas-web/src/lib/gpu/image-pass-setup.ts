import { type GpuImageSource, wrapBitmapImageSource } from "../media/hdr-image.ts";
import { extractLumaGrid } from "./luma-grid.ts";
import { HdrReconstructor } from "./hdr-reconstruct.ts";
import { clampAspectDims, uploadReconstructedCicp, uploadReconstructedGainMap } from "./hdr-upload.ts";
import { HtmlInCanvasPool, supportsHtmlInCanvas } from "./html-in-canvas.ts";
import {
  decodeDataUrlBlob,
  type ImageTextureCache,
  makeImageTextureBindGroup,
  type MediaAssetRef,
  type resolveImagePassConfig,
  type TextureEntry,
} from "./image-assets.ts";
import { IMAGE_WGSL } from "./image-shader.ts";
import { LiveFrameTexturePool } from "./live-frame-pool.ts";
import { computeMipLevelCount, createUploadPacer, GpuMipmapGenerator, MAX_MEDIA_IMAGE_DIM } from "./mipmap.ts";
import { estimateTextureVramBytes, MAX_HDR_IMAGE_DIM } from "./photo-lod.ts";
import {
  createPipeline,
  DynamicStorageBuffer,
  isLinearSurfaceFormat,
  TEX_USAGE_COPY_DST,
  TEX_USAGE_RENDER_TARGET,
  TEX_USAGE_SAMPLED,
  USAGE_COPY_DST,
  USAGE_UNIFORM,
} from "./webgpu-helpers.ts";
import type { GpuBufferLike, GpuDeviceLike, GpuPassLike, GpuPipelineLike, GpuTextureLike } from "./webgpu-types.ts";

export interface ImagePassGpuResources {
  pipeline: GpuPipelineLike;
  quadStore: DynamicStorageBuffer;
  sampler: unknown;
  fallbackTexture: GpuTextureLike;
  fallbackBindGroup: unknown;
  htmlInCanvas: HtmlInCanvasPool | null;
  liveFrames: LiveFrameTexturePool;
  mipmapGen: GpuMipmapGenerator;
  hdrReconstructor: HdrReconstructor | null;
  paceUpload: <T>(task: () => Promise<T>) => Promise<T>;
}

/** Create `ImagePass` WebGPU pipeline, linear trilinear sampler, 1x1 fallback texture, and optional HTML-in-Canvas pool. */
export function createImagePassGpuResources(opts: {
  device: GpuDeviceLike;
  format: string;
  uniformBuf: GpuBufferLike;
  maxDim: number;
  canvas?: HTMLCanvasElement | undefined;
  hdrCapable?: boolean | undefined;
}): ImagePassGpuResources {
  const { device, format, uniformBuf, maxDim, canvas } = opts;
  const pipeline = createPipeline(device, { code: IMAGE_WGSL, vs: "image_vs", fs: "image_fs" }, format, "premult");
  const edrBuf = device.createBuffer({ size: 16, usage: USAGE_UNIFORM | USAGE_COPY_DST });
  device.queue.writeBuffer(edrBuf, 0, new Float32Array([1.0, 1.0, 0.0, 0.0]));
  const quadStore = new DynamicStorageBuffer(device, pipeline, uniformBuf, {
    extraBindings: [{ binding: 2, buffer: edrBuf, owned: true }],
  });
  const sampler = device.createSampler({
    magFilter: "linear",
    minFilter: "linear",
    mipmapFilter: "linear",
    addressModeU: "clamp-to-edge",
    addressModeV: "clamp-to-edge",
  });
  const fallbackTexture = device.createTexture({
    size: [1, 1],
    format: "rgba8unorm",
    usage: TEX_USAGE_SAMPLED | TEX_USAGE_COPY_DST,
  });
  device.queue.writeTexture({ texture: fallbackTexture }, new Uint8Array([0, 0, 0, 0]), { bytesPerRow: 4 }, [1, 1]);
  const fallbackBindGroup = makeImageTextureBindGroup(device, pipeline, sampler, fallbackTexture);
  const hdrEnabled = opts.hdrCapable ?? isLinearSurfaceFormat(format);
  const htmlInCanvas =
    canvas && supportsHtmlInCanvas(canvas, device)
      ? new HtmlInCanvasPool({ canvas, device, pipeline, sampler, maxDim })
      : null;
  const liveFrames = new LiveFrameTexturePool({ device, pipeline, sampler, maxDim });
  const mipmapGen = new GpuMipmapGenerator(device);
  const hdrReconstructor = hdrEnabled ? new HdrReconstructor(device, mipmapGen) : null;
  const paceUpload = createUploadPacer();
  return {
    pipeline,
    quadStore,
    sampler,
    fallbackTexture,
    fallbackBindGroup,
    htmlInCanvas,
    liveFrames,
    mipmapGen,
    hdrReconstructor,
    paceUpload,
  };
}

/** Decode a safe widget snapshot data URL into an `ImageBitmap`, returning `null` on invalid or failed decode. */
export async function decodeWidgetSnapshotBitmap(
  dataUrl: string,
  createBitmapImpl: ((blob: Blob) => Promise<ImageBitmap>) | null,
): Promise<ImageBitmap | null> {
  const blob = decodeDataUrlBlob(dataUrl);
  if (!blob || !createBitmapImpl) return null;
  try {
    return await createBitmapImpl(blob);
  } catch {
    return null;
  }
}

/** Batch contiguous `DRAW_OP_IMAGE` quad instances sharing the same texture bind group. */
export function encodeImageQuadRuns(
  pass: GpuPassLike,
  range: { start: number; end: number },
  quadBindGroups: readonly unknown[],
  fallbackBindGroup: unknown,
): void {
  let idx = range.start;
  while (idx < range.end) {
    const group = quadBindGroups[idx] ?? fallbackBindGroup;
    let runEnd = idx + 1;
    while (runEnd < range.end && (quadBindGroups[runEnd] ?? fallbackBindGroup) === group) runEnd++;
    pass.setBindGroup(1, group);
    pass.draw(6, runEnd - idx, 0, idx);
    idx = runEnd;
  }
}

export interface PdfLoadDeps {
  cfg: ReturnType<typeof resolveImagePassConfig>;
  cache: ImageTextureCache;
  guestBoardParam: string | undefined;
  isDisposed: () => boolean;
  onCommit: (opts: { key: string; bitmap: ImageBitmap; pdfPageKey: string; ref: MediaAssetRef }) => Promise<void>;
  onTerminal: (key: string, status: "missing" | "corrupt", ref: MediaAssetRef) => void;
}

/** Fetch PDF blob bytes and dispatch worker page rasterization into `ImagePass`. */
export async function fetchAndRasterizePdfPage(
  deps: PdfLoadDeps,
  args: {
    assetKey: string;
    pageKey: string;
    sha256: string;
    pageIndex: number;
    bucket: { width: number; height: number };
  },
): Promise<void> {
  const ref: MediaAssetRef = { sha256: args.sha256, pageIndex: args.pageIndex };
  const res = await deps.cfg.blobCache.getBlobBytes(args.sha256, deps.guestBoardParam);
  if (deps.isDisposed() || !deps.cache.isPendingPdf(args.pageKey, args.assetKey)) return;
  if (res.status !== "loaded" || res.mime !== "application/pdf") {
    deps.cache.clearPendingPdf(args.pageKey, args.assetKey);
    deps.onTerminal(args.assetKey, res.status === "loaded" ? "corrupt" : res.status, ref);
    return;
  }
  deps.cfg.pdfRasterizer.requestPageBitmap({
    key: args.pageKey,
    bytes: res.bytes,
    pageIndex: args.pageIndex,
    targetPxW: args.bucket.width,
    targetPxH: args.bucket.height,
    onReady: (bitmap) => {
      deps.cache.clearPendingPdf(args.pageKey, args.assetKey);
      void deps.onCommit({ key: args.assetKey, bitmap, pdfPageKey: args.pageKey, ref });
    },
    onError: () => {
      deps.cache.clearPendingPdf(args.pageKey, args.assetKey);
      deps.onTerminal(args.assetKey, "corrupt", ref);
    },
  });
}

/** Fetch an image blob into a GPU-ready image source (preserving HDR on linear targets) and forward to `ImagePass`. */
export async function fetchAndCommitMediaImage(
  deps: Pick<PdfLoadDeps, "cfg" | "guestBoardParam" | "isDisposed" | "onTerminal"> & {
    isLinear: boolean;
    onCommitSource: (opts: {
      key: string;
      source: GpuImageSource;
      isHdrOrWide: boolean;
      ref: MediaAssetRef;
      targetMaxDim?: number | undefined;
    }) => Promise<void>;
  },
  key: string,
  sha256: string,
  targetMaxDim?: number,
): Promise<void> {
  const ref: MediaAssetRef = { sha256 };
  const blobCache = deps.cfg.blobCache;
  if (deps.isLinear && typeof blobCache.getImageSource === "function") {
    const res = await blobCache.getImageSource(sha256, deps.guestBoardParam, { preferHdrElement: true });
    if (deps.isDisposed()) {
      if (res.status === "loaded") res.source.release();
      return;
    }
    if (res.status !== "loaded") {
      deps.onTerminal(key, res.status, ref);
      return;
    }
    await deps.onCommitSource({ key, source: res.source, isHdrOrWide: res.isHdrOrWide, ref, targetMaxDim });
    return;
  }

  const res = await blobCache.getImageBitmap(sha256, deps.guestBoardParam);
  if (deps.isDisposed()) {
    if (res.status === "loaded") res.bitmap.close();
    return;
  }
  if (res.status !== "loaded") {
    deps.onTerminal(key, res.status, ref);
    return;
  }
  await deps.onCommitSource({
    key,
    source: wrapBitmapImageSource(res.bitmap),
    isHdrOrWide: false,
    ref,
    targetMaxDim,
  });
}

export interface CommitImageSourceOpts {
  key: string;
  source: GpuImageSource;
  isHdrOrWide: boolean;
  pdfPageKey?: string | undefined;
  ref?: MediaAssetRef | undefined;
  targetMaxDim?: number | undefined;
  isUpgrade?: boolean | undefined;
}

/** Choose GPU texture format: `rgba16float` (`extendedSRGB`) for HDR/wide-gamut images, `rgba8unorm` for SDR. */
export function selectUploadTextureFormat(isLinear: boolean, isHdrOrWide: boolean): "rgba16float" | "rgba8unorm" {
  return isLinear && isHdrOrWide ? "rgba16float" : "rgba8unorm";
}

type SimpleImageSource = Extract<GpuImageSource, { kind: "image" | "bitmap" }>;

function unwrapFallbackSource(source: GpuImageSource): SimpleImageSource {
  if (source.kind === "gainmap") {
    source.gainMap.close();
    return wrapBitmapImageSource(source.base) as Extract<GpuImageSource, { kind: "bitmap" }>;
  }
  if (source.kind === "cicp") {
    return wrapBitmapImageSource(source.bitmap) as Extract<GpuImageSource, { kind: "bitmap" }>;
  }
  return source;
}

async function downscaleOversizedSource(
  source: SimpleImageSource,
  maxDim: number,
  resizeBitmapImpl: (bmp: ImageBitmap, w: number, h: number) => Promise<ImageBitmap>,
): Promise<SimpleImageSource> {
  if (source.width <= maxDim && source.height <= maxDim) return source;
  const [w, h] = clampAspectDims(source.width, source.height, maxDim);
  if (source.kind === "bitmap") {
    const resized = await resizeBitmapImpl(source.bitmap, w, h);
    source.release();
    return wrapBitmapImageSource(resized) as Extract<GpuImageSource, { kind: "bitmap" }>;
  }
  if (typeof globalThis.createImageBitmap === "function") {
    const resized = await globalThis.createImageBitmap(source.element, {
      resizeWidth: w,
      resizeHeight: h,
      resizeQuality: "high",
    });
    source.release();
    return wrapBitmapImageSource(resized) as Extract<GpuImageSource, { kind: "bitmap" }>;
  }
  return source;
}

interface UploadGpuImageOpts {
  device: GpuDeviceLike;
  pipeline: GpuPipelineLike;
  sampler: unknown;
  source: GpuImageSource;
  maxDim: number;
  targetMaxDim?: number | undefined;
  resizeBitmapImpl: (bmp: ImageBitmap, w: number, h: number) => Promise<ImageBitmap>;
  isDisposed: () => boolean;
  isLinear: boolean;
  isHdrOrWide: boolean;
  mipmapGen?: GpuMipmapGenerator | null | undefined;
  hdrReconstructor?: HdrReconstructor | null | undefined;
  hdrHeadroom?: number | undefined;
  existingLumaGrid?: Uint8Array | undefined;
}

function resolveSimpleUploadBounds(
  opts: Pick<UploadGpuImageOpts, "maxDim" | "targetMaxDim">,
  format: "rgba16float" | "rgba8unorm",
  origLongest: number,
): { effectiveMax: number; reachedCeiling: boolean } {
  const ceiling = Math.min(opts.maxDim, format === "rgba16float" ? MAX_HDR_IMAGE_DIM : MAX_MEDIA_IMAGE_DIM);
  const effectiveMax = Math.min(ceiling, opts.targetMaxDim ?? ceiling);
  return { effectiveMax, reachedCeiling: origLongest <= effectiveMax || effectiveMax >= ceiling };
}

function resolveLumaGrid(source: CanvasImageSource, existing?: Uint8Array): Uint8Array | null {
  return existing ?? extractLumaGrid(source);
}

async function uploadSimpleImageTexture(opts: UploadGpuImageOpts): Promise<TextureEntry | null> {
  const format = selectUploadTextureFormat(opts.isLinear, opts.isHdrOrWide);
  const unwrapped = unwrapFallbackSource(opts.source);
  const { effectiveMax, reachedCeiling } = resolveSimpleUploadBounds(
    opts,
    format,
    Math.max(unwrapped.width, unwrapped.height),
  );
  const src = await downscaleOversizedSource(unwrapped, effectiveMax, opts.resizeBitmapImpl);
  if (opts.isDisposed()) {
    src.release();
    return null;
  }
  const w = Math.min(src.width, effectiveMax);
  const h = Math.min(src.height, effectiveMax);
  const mipLevelCount = opts.mipmapGen ? computeMipLevelCount(w, h) : 1;
  const texture = opts.device.createTexture({
    size: [w, h],
    format,
    usage: TEX_USAGE_SAMPLED | TEX_USAGE_COPY_DST | TEX_USAGE_RENDER_TARGET,
    ...(mipLevelCount > 1 ? { mipLevelCount } : {}),
  });
  const extSrc = src.kind === "image" ? src.element : src.bitmap;
  const lumaGrid = resolveLumaGrid(extSrc, opts.existingLumaGrid);
  const dst = opts.isLinear
    ? { texture, colorSpace: "srgb" as const, premultipliedAlpha: true }
    : { texture, premultipliedAlpha: true };
  opts.device.queue.copyExternalImageToTexture({ source: extSrc }, dst, [w, h]);
  src.release();
  opts.mipmapGen?.generate(texture, format, mipLevelCount);
  return {
    texture,
    bindGroup: makeImageTextureBindGroup(opts.device, opts.pipeline, opts.sampler, texture),
    estimatedBytes: estimateTextureVramBytes(w, h, format, mipLevelCount),
    lodBucket: opts.targetMaxDim ?? effectiveMax,
    reachedCeiling,
    ...(lumaGrid ? { lumaGrid } : {}),
    ...(format === "rgba16float" ? { isHdrTexture: true } : {}),
  };
}

function attachLumaGrid(entry: TextureEntry | null, lumaGrid: Uint8Array | null): TextureEntry | null {
  return entry && lumaGrid ? { ...entry, lumaGrid } : entry;
}

async function uploadGpuImageTexture(opts: UploadGpuImageOpts): Promise<TextureEntry | null> {
  if (opts.hdrReconstructor && opts.source.kind === "gainmap") {
    const lumaGrid = opts.existingLumaGrid ?? extractLumaGrid(opts.source.base);
    return attachLumaGrid(
      await uploadReconstructedGainMap({
        ...opts,
        reconstructor: opts.hdrReconstructor,
        source: opts.source,
        hdrHeadroom: opts.hdrHeadroom ?? 3.5,
      }),
      lumaGrid,
    );
  }
  if (opts.hdrReconstructor && opts.source.kind === "cicp") {
    const lumaGrid = opts.existingLumaGrid ?? extractLumaGrid(opts.source.bitmap);
    return attachLumaGrid(
      await uploadReconstructedCicp({
        ...opts,
        reconstructor: opts.hdrReconstructor,
        source: opts.source,
        hdrHeadroom: opts.hdrHeadroom ?? 3.5,
      }),
      lumaGrid,
    );
  }
  return uploadSimpleImageTexture(opts);
}

function reusableLumaGrid(cache: ImageTextureCache, key: string, isUpgrade?: boolean): Uint8Array | undefined {
  return isUpgrade ? cache.texByKey.get(key)?.lumaGrid : undefined;
}

/** Upload a decoded `GpuImageSource` via the frame pacer, store it in `ImageTextureCache`, and notify host callbacks. */
export async function commitGpuImageSource(
  ctx: {
    device: GpuDeviceLike;
    gpu: ImagePassGpuResources;
    cfg: ReturnType<typeof resolveImagePassConfig>;
    cache: ImageTextureCache;
    hdrCapable: boolean;
    hdrHeadroom: number;
    isDisposed: () => boolean;
    onCommitted: (key: string, ref?: MediaAssetRef) => void;
    onTerminal: (key: string, status: "missing" | "corrupt", ref?: MediaAssetRef) => void;
  },
  opts: CommitImageSourceOpts,
): Promise<void> {
  const { key, source, isHdrOrWide, pdfPageKey, ref, targetMaxDim, isUpgrade } = opts;
  if (ctx.isDisposed() || source.width <= 0 || source.height <= 0) {
    source.release();
    if (!ctx.isDisposed() && !isUpgrade) ctx.onTerminal(key, "corrupt", ref);
    return;
  }
  try {
    const existingLumaGrid = reusableLumaGrid(ctx.cache, key, isUpgrade);
    const entry = await ctx.gpu.paceUpload(() =>
      uploadGpuImageTexture({
        device: ctx.device,
        pipeline: ctx.gpu.pipeline,
        sampler: ctx.gpu.sampler,
        source,
        maxDim: ctx.cfg.maxDim,
        targetMaxDim,
        resizeBitmapImpl: ctx.cfg.resizeBitmapImpl,
        isDisposed: ctx.isDisposed,
        isLinear: ctx.hdrCapable,
        isHdrOrWide,
        mipmapGen: ctx.gpu.mipmapGen,
        hdrReconstructor: ctx.gpu.hdrReconstructor,
        hdrHeadroom: ctx.hdrHeadroom,
        existingLumaGrid,
      }),
    );
    if (!entry) return;
    ctx.cache.store(key, entry, pdfPageKey);
    ctx.onCommitted(key, ref);
  } catch {
    source.release();
    if (!isUpgrade) ctx.onTerminal(key, "corrupt", ref);
  }
}

/** Build `fetchAndCommitMediaImage` / `fetchAndRasterizePdfPage` dependency callbacks for `ImagePass`. */
export function buildMediaLoaderDeps(opts: {
  cfg: ReturnType<typeof resolveImagePassConfig>;
  cache: ImageTextureCache;
  isLinear: boolean;
  guestBoardParam: string | undefined;
  isUpgrade: boolean;
  isDisposed: () => boolean;
  commit: (o: CommitImageSourceOpts) => Promise<void>;
  onTerminal: (k: string, s: "missing" | "corrupt", r: MediaAssetRef) => void;
}) {
  return {
    cfg: opts.cfg,
    cache: opts.cache,
    isLinear: opts.isLinear,
    guestBoardParam: opts.guestBoardParam,
    isDisposed: opts.isDisposed,
    onCommit: (o: { key: string; bitmap: ImageBitmap; pdfPageKey?: string; ref?: MediaAssetRef }) =>
      opts.commit({ ...o, source: wrapBitmapImageSource(o.bitmap), isHdrOrWide: false, isUpgrade: opts.isUpgrade }),
    onCommitSource: (o: Omit<CommitImageSourceOpts, "pdfPageKey" | "isUpgrade">) =>
      opts.commit({ ...o, isUpgrade: opts.isUpgrade }),
    onTerminal: (k: string, s: "missing" | "corrupt", r: MediaAssetRef) => {
      if (!opts.isUpgrade) opts.onTerminal(k, s, r);
    },
  };
}
