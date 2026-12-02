/**
 * Shared zoom-aware photo LOD bucket selection, upgrade hysteresis, and mipmapped VRAM byte
 * accounting — conceptually 1:1 with iPad Metal `PhotoLodPolicy` (`MetalImageTextureCache.swift`).
 */

const PHOTO_LOD_BUCKETS = [256, 512, 1024, 2048, 4096] as const;
const DEFAULT_PHOTO_LOD_BUCKET = 1024;
const PHOTO_LOD_UPGRADE_HYSTERESIS = 1.15;
export const PHOTO_LOD_UPGRADE_DEBOUNCE_MS = 120;
export const MAX_HDR_IMAGE_DIM = 2048;
export const DEFAULT_MAX_CACHED_VRAM_BYTES = 256 * 1024 * 1024;

/** Pick the smallest power-of-2 bucket covering `max(targetPxW, targetPxH)`, clamped to `maxDim`. */
export function selectPhotoLodBucket(targetPxW: number, targetPxH: number, maxDim: number): number {
  const clampedMax = Math.max(PHOTO_LOD_BUCKETS[0], Math.floor(maxDim));
  const reqMax = Math.max(
    Number.isFinite(targetPxW) ? Math.floor(targetPxW) : 0,
    Number.isFinite(targetPxH) ? Math.floor(targetPxH) : 0,
  );
  if (reqMax <= 0) return Math.min(DEFAULT_PHOTO_LOD_BUCKET, clampedMax);
  const capped = Math.min(reqMax, clampedMax);
  for (const bucket of PHOTO_LOD_BUCKETS) {
    if (bucket >= capped) return bucket;
  }
  return clampedMax;
}

export interface PhotoLodUpgradeQuery {
  readonly currentBucket: number;
  readonly reachedCeiling: boolean;
  readonly targetPxW: number;
  readonly targetPxH: number;
  readonly maxDim: number;
}

/**
 * Return a higher LOD bucket only when zooming in past hysteresis AND the resident texture has not
 * yet hit its native or HDR resolution ceiling. Zooming out never re-decodes (GPU mipmaps handle it).
 */
export function upgradePhotoLodBucketIfNeeded(query: PhotoLodUpgradeQuery): number | null {
  if (query.reachedCeiling) return null;
  const reqMax = Math.max(
    Number.isFinite(query.targetPxW) ? query.targetPxW : 0,
    Number.isFinite(query.targetPxH) ? query.targetPxH : 0,
  );
  if (reqMax <= 0) return null;
  const desired = selectPhotoLodBucket(query.targetPxW, query.targetPxH, query.maxDim);
  if (desired <= query.currentBucket) return null;
  if (reqMax <= query.currentBucket * PHOTO_LOD_UPGRADE_HYSTERESIS) return null;
  return desired;
}

/** Estimate GPU VRAM footprint in bytes (including ~4/3 multiplier for full mipmap pyramids). */
export function estimateTextureVramBytes(width: number, height: number, format: string, mipLevelCount: number): number {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  let bpp = 4;
  if (format === "rgba16float") bpp = 8;
  else if (format === "rgba32float") bpp = 16;
  const base = w * h * bpp;
  return mipLevelCount > 1 ? Math.floor((base * 4) / 3) : base;
}
