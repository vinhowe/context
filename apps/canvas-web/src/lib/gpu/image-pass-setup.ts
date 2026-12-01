import { type DrawableCanvasLike, HtmlInCanvasPool, supportsHtmlInCanvas } from "./html-in-canvas.ts";
import {
  decodeDataUrlBlob,
  type ImageTextureCache,
  makeImageTextureBindGroup,
  type MediaAssetRef,
  type resolveImagePassConfig,
} from "./image-assets.ts";
import { IMAGE_WGSL } from "./image-shader.ts";
import { LiveFrameTexturePool } from "./live-frame-pool.ts";
import { createPipeline, DynamicStorageBuffer, TEX_USAGE_COPY_DST, TEX_USAGE_SAMPLED } from "./webgpu-helpers.ts";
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
  const htmlInCanvas =
    canvas && supportsHtmlInCanvas(canvas, device)
      ? new HtmlInCanvasPool({
          canvas: canvas as DrawableCanvasLike,
          device,
          pipeline,
          sampler,
          maxDim,
        })
      : null;
  const liveFrames = new LiveFrameTexturePool({ device, pipeline, sampler, maxDim });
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

/** Fetch an image blob into an `ImageBitmap` and forward result/terminal status to `ImagePass`. */
export async function fetchAndCommitMediaImage(
  deps: Pick<PdfLoadDeps, "cfg" | "guestBoardParam" | "isDisposed" | "onTerminal"> & {
    onCommit: (opts: { key: string; bitmap: ImageBitmap; ref: MediaAssetRef }) => Promise<void>;
  },
  key: string,
  sha256: string,
): Promise<void> {
  const ref: MediaAssetRef = { sha256 };
  const res = await deps.cfg.blobCache.getImageBitmap(sha256, deps.guestBoardParam);
  if (deps.isDisposed()) {
    if (res.status === "loaded") res.bitmap.close();
    return;
  }
  if (res.status !== "loaded") {
    deps.onTerminal(key, res.status, ref);
    return;
  }
  await deps.onCommit({ key, bitmap: res.bitmap, ref });
}
