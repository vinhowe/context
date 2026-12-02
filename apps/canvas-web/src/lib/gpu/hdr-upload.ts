import type { GpuImageSource } from "../media/hdr-image.ts";
import type { HdrReconstructor } from "./hdr-reconstruct.ts";
import { makeImageTextureBindGroup, type TextureEntry } from "./image-assets.ts";
import { computeMipLevelCount } from "./mipmap.ts";
import { estimateTextureVramBytes, MAX_HDR_IMAGE_DIM } from "./photo-lod.ts";
import { TEX_USAGE_COPY_DST, TEX_USAGE_RENDER_TARGET, TEX_USAGE_SAMPLED } from "./webgpu-helpers.ts";
import type { GpuDeviceLike, GpuPipelineLike, GpuTextureLike } from "./webgpu-types.ts";

export interface HdrUploadBaseOpts {
  device: GpuDeviceLike;
  pipeline: GpuPipelineLike;
  sampler: unknown;
  reconstructor: HdrReconstructor;
  maxDim: number;
  targetMaxDim?: number | undefined;
  resizeBitmapImpl: (bmp: ImageBitmap, w: number, h: number) => Promise<ImageBitmap>;
  isDisposed: () => boolean;
  hdrHeadroom: number;
}

export function clampAspectDims(w: number, h: number, maxDim: number): [number, number] {
  if (w <= maxDim && h <= maxDim) return [w, h];
  const scale = maxDim / Math.max(w, h);
  return [Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale))];
}

async function downscaleBitmapIfNeeded(
  bitmap: ImageBitmap,
  maxDim: number,
  resizeBitmapImpl: (bmp: ImageBitmap, w: number, h: number) => Promise<ImageBitmap>,
): Promise<{ bitmap: ImageBitmap; owned: boolean }> {
  if (bitmap.width <= maxDim && bitmap.height <= maxDim) return { bitmap, owned: false };
  const [w, h] = clampAspectDims(bitmap.width, bitmap.height, maxDim);
  return { bitmap: await resizeBitmapImpl(bitmap, w, h), owned: true };
}

function uploadTempBitmap(
  device: GpuDeviceLike,
  bitmap: ImageBitmap,
  format: "rgba16float" | "rgba8unorm",
  maxDim: number,
): { tex: GpuTextureLike; w: number; h: number } {
  const w = Math.min(bitmap.width, maxDim);
  const h = Math.min(bitmap.height, maxDim);
  const tex = device.createTexture({
    size: [w, h],
    format,
    usage: TEX_USAGE_SAMPLED | TEX_USAGE_COPY_DST | TEX_USAGE_RENDER_TARGET,
  });
  device.queue.copyExternalImageToTexture(
    { source: bitmap },
    format === "rgba16float"
      ? { texture: tex, colorSpace: "srgb", premultipliedAlpha: false }
      : { texture: tex, premultipliedAlpha: false },
    [w, h],
  );
  return { tex, w, h };
}

/** Upload and GPU-reconstruct a gain-map JPEG into a cached `rgba16float` extendedSRGB texture. */
export async function uploadReconstructedGainMap(
  opts: HdrUploadBaseOpts & { source: Extract<GpuImageSource, { kind: "gainmap" }> },
): Promise<TextureEntry | null> {
  const hdrCeiling = Math.min(opts.maxDim, MAX_HDR_IMAGE_DIM);
  const cap = Math.min(hdrCeiling, opts.targetMaxDim ?? hdrCeiling);
  const origLongest = Math.max(opts.source.base.width, opts.source.base.height);
  const reachedCeiling = origLongest <= cap || cap >= hdrCeiling;
  const baseRes = await downscaleBitmapIfNeeded(opts.source.base, cap, opts.resizeBitmapImpl);
  const gainRes = await downscaleBitmapIfNeeded(opts.source.gainMap, cap, opts.resizeBitmapImpl);
  if (opts.isDisposed()) {
    if (baseRes.owned) baseRes.bitmap.close();
    if (gainRes.owned) gainRes.bitmap.close();
    opts.source.release();
    return null;
  }
  const base = uploadTempBitmap(opts.device, baseRes.bitmap, "rgba16float", cap);
  const gain = uploadTempBitmap(opts.device, gainRes.bitmap, "rgba8unorm", cap);
  try {
    const texture = opts.reconstructor.reconstructGainMap({
      baseTex: base.tex,
      gainTex: gain.tex,
      width: base.w,
      height: base.h,
      meta: opts.source.meta,
      targetHeadroom: opts.hdrHeadroom,
    });
    const mipLevelCount = computeMipLevelCount(base.w, base.h);
    return {
      texture,
      bindGroup: makeImageTextureBindGroup(opts.device, opts.pipeline, opts.sampler, texture),
      isHdrReconstructed: true,
      estimatedBytes: estimateTextureVramBytes(base.w, base.h, "rgba16float", mipLevelCount),
      lodBucket: opts.targetMaxDim ?? cap,
      reachedCeiling,
    };
  } finally {
    base.tex.destroy();
    gain.tex.destroy();
    if (baseRes.owned) baseRes.bitmap.close();
    if (gainRes.owned) gainRes.bitmap.close();
    opts.source.release();
  }
}

/** Upload and GPU-reconstruct a PQ/HLG CICP PNG or AVIF into a cached `rgba16float` extendedSRGB texture. */
export async function uploadReconstructedCicp(
  opts: HdrUploadBaseOpts & { source: Extract<GpuImageSource, { kind: "cicp" }> },
): Promise<TextureEntry | null> {
  const hdrCeiling = Math.min(opts.maxDim, MAX_HDR_IMAGE_DIM);
  const cap = Math.min(hdrCeiling, opts.targetMaxDim ?? hdrCeiling);
  const origLongest = Math.max(opts.source.bitmap.width, opts.source.bitmap.height);
  const reachedCeiling = origLongest <= cap || cap >= hdrCeiling;
  const bmpRes = await downscaleBitmapIfNeeded(opts.source.bitmap, cap, opts.resizeBitmapImpl);
  if (opts.isDisposed()) {
    if (bmpRes.owned) bmpRes.bitmap.close();
    opts.source.release();
    return null;
  }
  const raw = uploadTempBitmap(opts.device, bmpRes.bitmap, "rgba8unorm", cap);
  try {
    const texture = opts.reconstructor.reconstructCicp({
      rawTex: raw.tex,
      width: raw.w,
      height: raw.h,
      cicp: opts.source.cicp,
      targetHeadroom: opts.hdrHeadroom,
    });
    const mipLevelCount = computeMipLevelCount(raw.w, raw.h);
    return {
      texture,
      bindGroup: makeImageTextureBindGroup(opts.device, opts.pipeline, opts.sampler, texture),
      isHdrReconstructed: true,
      estimatedBytes: estimateTextureVramBytes(raw.w, raw.h, "rgba16float", mipLevelCount),
      lodBucket: opts.targetMaxDim ?? cap,
      reachedCeiling,
    };
  } finally {
    raw.tex.destroy();
    if (bmpRes.owned) bmpRes.bitmap.close();
    opts.source.release();
  }
}
