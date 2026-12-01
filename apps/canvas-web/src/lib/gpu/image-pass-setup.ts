import { type GpuImageSource, wrapBitmapImageSource } from "../media/hdr-image.ts";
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
import {
  createPipeline,
  DynamicStorageBuffer,
  isLinearSurfaceFormat,
  TEX_USAGE_COPY_DST,
  TEX_USAGE_RENDER_TARGET,
  TEX_USAGE_SAMPLED,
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
}

/** Create `ImagePass` WebGPU pipeline, linear sampler, 1x1 fallback texture, and optional HTML-in-Canvas pool. */
export function createImagePassGpuResources(opts: {
  device: GpuDeviceLike;
  format: string;
  uniformBuf: GpuBufferLike;
  maxDim: number;
  canvas?: HTMLCanvasElement | undefined;
}): ImagePassGpuResources {
  const { device, format, uniformBuf, maxDim, canvas } = opts;
  const pipeline = createPipeline(device, IMAGE_WGSL, format, "premult");
  const quadStore = new DynamicStorageBuffer(device, pipeline, uniformBuf);
  const sampler = device.createSampler({
    magFilter: "linear",
    minFilter: "linear",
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
  const isLinear = isLinearSurfaceFormat(format);
  const htmlInCanvas =
    canvas && supportsHtmlInCanvas(canvas, device)
      ? new HtmlInCanvasPool({
          canvas,
          device,
          pipeline,
          sampler,
          maxDim,
          isLinear,
        })
      : null;
  const liveFrames = new LiveFrameTexturePool({ device, pipeline, sampler, maxDim, isLinear });
  return { pipeline, quadStore, sampler, fallbackTexture, fallbackBindGroup, htmlInCanvas, liveFrames };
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
    }) => Promise<void>;
  },
  key: string,
  sha256: string,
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
    await deps.onCommitSource({ key, source: res.source, isHdrOrWide: res.isHdrOrWide, ref });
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
  await deps.onCommitSource({ key, source: wrapBitmapImageSource(res.bitmap), isHdrOrWide: false, ref });
}

export interface CommitImageSourceOpts {
  key: string;
  source: GpuImageSource;
  isHdrOrWide: boolean;
  pdfPageKey?: string | undefined;
  ref?: MediaAssetRef | undefined;
}

/** Choose GPU texture format matching the render target's color encoding and the image's dynamic range. */
export function selectUploadTextureFormat(
  isLinear: boolean,
  isHdrOrWide: boolean,
): "rgba16float" | "rgba8unorm-srgb" | "rgba8unorm" {
  if (!isLinear) return "rgba8unorm";
  return isHdrOrWide ? "rgba16float" : "rgba8unorm-srgb";
}

async function downscaleOversizedSource(
  source: GpuImageSource,
  maxDim: number,
  resizeBitmapImpl: (bmp: ImageBitmap, w: number, h: number) => Promise<ImageBitmap>,
): Promise<GpuImageSource> {
  if (source.width <= maxDim && source.height <= maxDim) return source;
  const scale = maxDim / Math.max(source.width, source.height);
  const w = Math.max(1, Math.round(source.width * scale));
  const h = Math.max(1, Math.round(source.height * scale));
  if (source.kind === "bitmap") {
    const resized = await resizeBitmapImpl(source.bitmap, w, h);
    source.release();
    return wrapBitmapImageSource(resized);
  }
  if (typeof globalThis.createImageBitmap === "function") {
    const resized = await globalThis.createImageBitmap(source.element, {
      resizeWidth: w,
      resizeHeight: h,
      resizeQuality: "high",
    });
    source.release();
    return wrapBitmapImageSource(resized);
  }
  return source;
}

export async function uploadGpuImageTexture(opts: {
  device: GpuDeviceLike;
  pipeline: GpuPipelineLike;
  sampler: unknown;
  source: GpuImageSource;
  maxDim: number;
  resizeBitmapImpl: (bmp: ImageBitmap, w: number, h: number) => Promise<ImageBitmap>;
  isDisposed: () => boolean;
  isLinear: boolean;
  isHdrOrWide: boolean;
}): Promise<TextureEntry | null> {
  const src = await downscaleOversizedSource(opts.source, opts.maxDim, opts.resizeBitmapImpl);
  if (opts.isDisposed()) {
    src.release();
    return null;
  }
  const w = Math.min(src.width, opts.maxDim);
  const h = Math.min(src.height, opts.maxDim);
  const format = selectUploadTextureFormat(opts.isLinear, opts.isHdrOrWide);
  const texture = opts.device.createTexture({
    size: [w, h],
    format,
    usage: TEX_USAGE_SAMPLED | TEX_USAGE_COPY_DST | TEX_USAGE_RENDER_TARGET,
  });
  const extSource = src.kind === "image" ? src.element : src.bitmap;
  opts.device.queue.copyExternalImageToTexture(
    { source: extSource },
    opts.isLinear ? { texture, colorSpace: "srgb", premultipliedAlpha: true } : { texture, premultipliedAlpha: true },
    [w, h],
  );
  src.release();
  return { texture, bindGroup: makeImageTextureBindGroup(opts.device, opts.pipeline, opts.sampler, texture) };
}
