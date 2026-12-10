import { BlobCache } from "../media/blob-cache.ts";
import { PdfRasterizer } from "../media/pdf-rasterizer.ts";
import { isSafeImageDataUrl } from "../wasm/widget-types.ts";
import { IMAGE_STATE_CORRUPT, IMAGE_STATE_LOADING, IMAGE_STATE_MISSING } from "./image-shader.ts";
import type { LiveDrawableUvRect } from "./live-drawable-slice.ts";
import { DEFAULT_MAX_CACHED_VRAM_BYTES, PHOTO_LOD_UPGRADE_DEBOUNCE_MS } from "./photo-lod.ts";
import type { MediaAssetStatus, MediaRenderContext } from "./types.ts";
import type { GpuDeviceLike, GpuPipelineLike, GpuTextureLike } from "./webgpu-types.ts";

const MISSING_RETRY_COOLDOWN_MS = 4000;

export interface ImagePassOptions {
  blobCache?: BlobCache | undefined;
  pdfRasterizer?: PdfRasterizer | undefined;
  createImageBitmapImpl?: ((blob: Blob) => Promise<ImageBitmap>) | undefined;
  resizeImageBitmapImpl?: ((bmp: ImageBitmap, width: number, height: number) => Promise<ImageBitmap>) | undefined;
  maxCachedTextures?: number | undefined;
  maxCachedBytes?: number | undefined;
  lodUpgradeDebounceMs?: number | undefined;
  missingRetryCooldownMs?: number | undefined;
  nowMs?: (() => number) | undefined;
  mediaContext?: MediaRenderContext | undefined;
  hdrHeadroom?: number | undefined;
  hdrCapable?: boolean | undefined;
}

export interface TextureEntry {
  texture: GpuTextureLike;
  bindGroup: unknown;
  isHdrReconstructed?: boolean | undefined;
  isHdrTexture?: boolean | undefined;
  estimatedBytes?: number | undefined;
  lodBucket?: number | undefined;
  reachedCeiling?: boolean | undefined;
  lumaGrid?: Uint8Array | undefined;
}

export interface ResolvedSlot {
  state: number;
  bindGroup: unknown;
  isHdr?: boolean | undefined;
  uvRect?: LiveDrawableUvRect | undefined;
  lumaGrid?: Uint8Array | undefined;
  liveTexture?: GpuTextureLike | undefined;
}

export type FailureOrLoadingState = "loading" | "missing" | "corrupt";

export interface StagingBuffers {
  buf: ArrayBuffer;
  f32: Float32Array;
  u32: Uint32Array;
}

export interface MediaAssetRef {
  sha256: string;
  pageIndex?: number | undefined;
}

export function createStagingBuffers(floatCap: number): StagingBuffers {
  const buf = new ArrayBuffer(floatCap * 4);
  return { buf, f32: new Float32Array(buf), u32: new Uint32Array(buf) };
}

export function ensureStagingBuffers(cur: StagingBuffers, neededFloats: number): StagingBuffers {
  if (cur.f32.length >= neededFloats) return cur;
  let nextFloats = cur.f32.length;
  while (nextFloats < neededFloats) nextFloats *= 2;
  return createStagingBuffers(nextFloats);
}

export function makeImageTextureBindGroup(
  device: GpuDeviceLike,
  pipeline: GpuPipelineLike,
  sampler: unknown,
  texture: GpuTextureLike,
): unknown {
  return device.createBindGroup({
    layout: pipeline.getBindGroupLayout(1),
    entries: [
      { binding: 0, resource: texture.createView() },
      { binding: 1, resource: sampler },
    ],
  });
}

export function toEngineMediaStatus(status: FailureOrLoadingState | "loaded"): MediaAssetStatus {
  if (status === "corrupt") return "error";
  return status;
}

export class MediaStatusReporter {
  private readonly lastByKey = new Map<string, MediaAssetStatus>();

  report(ctx: MediaRenderContext, ref: MediaAssetRef | undefined, status: MediaAssetStatus): void {
    if (!ref?.sha256 || !ctx.onAssetStatusChange) return;
    const norm = ref.sha256.toLowerCase();
    const key = ref.pageIndex === undefined ? norm : `${norm}:${ref.pageIndex}`;
    if (this.lastByKey.get(key) === status) return;
    this.lastByKey.set(key, status);
    ctx.onAssetStatusChange(norm, ref.pageIndex, status);
  }

  clear(): void {
    this.lastByKey.clear();
  }
}

const DEFAULT_MAX_CACHED_TEXTURES = 512;
const MAX_TEXTURE_DIM = 8192;

function resolveBitmapFactory(options: ImagePassOptions): ((blob: Blob) => Promise<ImageBitmap>) | null {
  if (options.createImageBitmapImpl) return options.createImageBitmapImpl;
  return typeof globalThis.createImageBitmap === "function" ? globalThis.createImageBitmap.bind(globalThis) : null;
}

function resolveBudgetConfig(options: ImagePassOptions) {
  return {
    maxCachedTextures: Math.max(1, options.maxCachedTextures ?? DEFAULT_MAX_CACHED_TEXTURES),
    maxCachedBytes: Math.max(1, options.maxCachedBytes ?? DEFAULT_MAX_CACHED_VRAM_BYTES),
    lodUpgradeDebounceMs: Math.max(0, options.lodUpgradeDebounceMs ?? PHOTO_LOD_UPGRADE_DEBOUNCE_MS),
    missingRetryCooldownMs: Math.max(0, options.missingRetryCooldownMs ?? MISSING_RETRY_COOLDOWN_MS),
  };
}

export function resolveImagePassConfig(device: GpuDeviceLike, options: ImagePassOptions) {
  const maxDim = Math.max(1, Math.min(MAX_TEXTURE_DIM, device.limits?.maxTextureDimension2D ?? MAX_TEXTURE_DIM));
  return {
    maxDim,
    ...resolveBudgetConfig(options),
    nowMs: options.nowMs ?? (() => Date.now()),
    ownsBlobCache: !options.blobCache,
    ownsPdfRasterizer: !options.pdfRasterizer,
    blobCache: options.blobCache ?? new BlobCache(),
    pdfRasterizer: options.pdfRasterizer ?? new PdfRasterizer({ maxTextureDimension2D: maxDim }),
    createBitmapImpl: resolveBitmapFactory(options),
    resizeBitmapImpl: options.resizeImageBitmapImpl ?? defaultResizeBitmap,
    mediaCtx: options.mediaContext ?? {},
  };
}

function hashString64(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

function safePercentDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw.replace(/%[0-9a-f]{2}/gi, (hex) => String.fromCharCode(Number.parseInt(hex.slice(1), 16)));
  }
}

export function decodeDataUrlBlob(dataUrl: string): Blob | null {
  if (!isSafeImageDataUrl(dataUrl)) return null;
  const comma = dataUrl.indexOf(",");
  if (comma <= 5) return null;
  const header = dataUrl.slice(5, comma).toLowerCase();
  const payload = dataUrl.slice(comma + 1);
  const semi = header.indexOf(";");
  const mime = semi >= 0 ? header.slice(0, semi) : header;
  try {
    if (header.endsWith(";base64")) {
      const binary = atob(payload);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return new Blob([bytes], { type: mime });
    }
    return new Blob([safePercentDecode(payload)], { type: mime });
  } catch {
    return null;
  }
}

function defaultResizeBitmap(bmp: ImageBitmap, width: number, height: number): Promise<ImageBitmap> {
  return globalThis.createImageBitmap(bmp, 0, 0, bmp.width, bmp.height, {
    resizeWidth: width,
    resizeHeight: height,
    resizeQuality: "high",
  });
}

export function stateToCode(status: FailureOrLoadingState): number {
  if (status === "missing") return IMAGE_STATE_MISSING;
  if (status === "corrupt") return IMAGE_STATE_CORRUPT;
  return IMAGE_STATE_LOADING;
}

/** Stable cache key for a widget raster snapshot descriptor, or `null` if unsafe/missing. */
export function snapshotCacheKey(desc: {
  data_url_hash?: number | undefined;
  data_url?: string | undefined;
}): string | null {
  if (typeof desc.data_url_hash === "number" && desc.data_url_hash > 0) return `widget:h:${desc.data_url_hash}`;
  if (desc.data_url && isSafeImageDataUrl(desc.data_url)) {
    return `widget:${hashString64(desc.data_url)}:${desc.data_url.length}`;
  }
  return null;
}

/** LRU GPU texture cache + status tracker for `ImagePass`. */
export class ImageTextureCache {
  readonly texByKey = new Map<string, TextureEntry>();
  readonly statusByKey = new Map<string, FailureOrLoadingState>();
  readonly missingAtByKey = new Map<string, number>();
  readonly latestPdfByPage = new Map<string, string>();
  readonly pendingPdfAssetByPage = new Map<string, string>();
  private readonly maxCachedTextures: number;
  private readonly maxCachedBytes: number;
  private readonly missingRetryCooldownMs: number;
  private totalBytes = 0;
  private cacheVersion = 0;
  private visibleKeys: ReadonlySet<string> = new Set();

  constructor(
    maxCachedTextures: number,
    missingRetryCooldownMs = MISSING_RETRY_COOLDOWN_MS,
    maxCachedBytes = DEFAULT_MAX_CACHED_VRAM_BYTES,
  ) {
    this.maxCachedTextures = maxCachedTextures;
    this.maxCachedBytes = Math.max(1, maxCachedBytes);
    this.missingRetryCooldownMs = Math.max(0, missingRetryCooldownMs);
  }

  get totalVramBytes(): number {
    return this.totalBytes;
  }

  get version(): number {
    return this.cacheVersion;
  }

  isAtOrOverBudget(): boolean {
    return this.texByKey.size >= this.maxCachedTextures || this.totalBytes >= this.maxCachedBytes;
  }

  isOverByteBudget(): boolean {
    return this.totalBytes > this.maxCachedBytes && this.texByKey.size > 1;
  }

  /** Pick the highest-VRAM visible photo texture whose resident LOD exceeds its current target bucket. */
  pickOversizedVisibleKey(opts: {
    desiredBuckets: ReadonlyMap<string, number>;
    inFlight: ReadonlyMap<string, number>;
    protectedKey: string;
  }): { key: string; targetBucket: number } | null {
    let best: { key: string; targetBucket: number; bytes: number } | null = null;
    for (const [key, entry] of this.texByKey) {
      const target = this.oversizedTarget(key, entry, opts);
      const bytes = entry.estimatedBytes ?? 0;
      if (target !== null && bytes > (best?.bytes ?? 0)) best = { key, targetBucket: target, bytes };
    }
    return best ? { key: best.key, targetBucket: best.targetBucket } : null;
  }

  private oversizedTarget(
    key: string,
    entry: TextureEntry,
    opts: { desiredBuckets: ReadonlyMap<string, number>; inFlight: ReadonlyMap<string, number>; protectedKey: string },
  ): number | null {
    if (key === opts.protectedKey || !key.startsWith("img:") || !this.visibleKeys.has(key) || opts.inFlight.has(key)) {
      return null;
    }
    const desired = opts.desiredBuckets.get(key) ?? 0;
    return desired > 0 && (entry.lodBucket ?? 0) > desired ? desired : null;
  }

  setVisibleKeys(keys: ReadonlySet<string>): void {
    this.visibleKeys = keys;
  }

  readStatus(key: string, nowMs: number): FailureOrLoadingState | undefined {
    const status = this.statusByKey.get(key);
    if (status === "missing") {
      const failedAt = this.missingAtByKey.get(key);
      if (failedAt !== undefined && nowMs - failedAt >= this.missingRetryCooldownMs) {
        this.statusByKey.delete(key);
        this.missingAtByKey.delete(key);
        return undefined;
      }
    }
    return status;
  }

  setStatus(key: string, status: FailureOrLoadingState, nowMs = Date.now()): void {
    const prev = this.statusByKey.get(key);
    this.statusByKey.set(key, status);
    if (status === "missing") {
      this.missingAtByKey.set(key, nowMs);
    } else {
      this.missingAtByKey.delete(key);
    }
    if (prev !== status) this.cacheVersion++;
  }

  /** Clear a `"loading"` placeholder when a queued photo scrolls offscreen before decoding starts. */
  clearLoadingStatus(key: string): void {
    if (this.statusByKey.get(key) === "loading") {
      this.statusByKey.delete(key);
      this.cacheVersion++;
    }
  }

  /** True if any visible missing asset has passed its retry cooldown; prunes expired offscreen entries. */
  hasRetryableMissing(nowMs: number): boolean {
    if (this.missingAtByKey.size === 0) return false;
    let retryVisible = false;
    for (const [key, failedAt] of this.missingAtByKey) {
      if (nowMs - failedAt < this.missingRetryCooldownMs) continue;
      if (this.isKeyVisible(key)) {
        retryVisible = true;
      } else {
        this.statusByKey.delete(key);
        this.missingAtByKey.delete(key);
      }
    }
    return retryVisible;
  }

  private isKeyVisible(key: string): boolean {
    if (this.visibleKeys.has(key)) return true;
    if (!key.startsWith("pdf:")) return false;
    const lastColon = key.lastIndexOf(":");
    return lastColon > 4 && this.visibleKeys.has(key.slice(0, lastColon));
  }

  touch(key: string): TextureEntry | null {
    const entry = this.texByKey.get(key);
    if (!entry) return null;
    this.texByKey.delete(key);
    this.texByKey.set(key, entry);
    return entry;
  }

  rebindAll(device: GpuDeviceLike, pipeline: GpuPipelineLike, sampler: unknown): void {
    for (const entry of this.texByKey.values()) {
      entry.bindGroup = makeImageTextureBindGroup(device, pipeline, sampler, entry.texture);
    }
    this.cacheVersion++;
  }

  touchLatestPdf(pageKey: string): TextureEntry | null {
    const prevKey = this.latestPdfByPage.get(pageKey);
    return prevKey ? this.touch(prevKey) : null;
  }

  beginPendingPdf(pageKey: string, assetKey: string): void {
    const prevKey = this.pendingPdfAssetByPage.get(pageKey);
    if (prevKey && prevKey !== assetKey && this.statusByKey.get(prevKey) === "loading") {
      this.statusByKey.delete(prevKey);
    }
    this.pendingPdfAssetByPage.set(pageKey, assetKey);
    this.setStatus(assetKey, "loading");
  }

  clearPendingPdf(pageKey: string, assetKey: string): void {
    if (this.pendingPdfAssetByPage.get(pageKey) === assetKey) {
      this.pendingPdfAssetByPage.delete(pageKey);
    }
  }

  isPendingPdf(pageKey: string, assetKey: string): boolean {
    return this.pendingPdfAssetByPage.get(pageKey) === assetKey;
  }

  store(key: string, entry: TextureEntry, pdfPageKey?: string): void {
    this.destroyCachedTexture(key);
    const prevPdfAssetKey = pdfPageKey ? this.latestPdfByPage.get(pdfPageKey) : undefined;
    this.texByKey.set(key, entry);
    this.totalBytes += entry.estimatedBytes ?? 0;
    this.statusByKey.delete(key);
    this.missingAtByKey.delete(key);
    if (pdfPageKey) {
      this.latestPdfByPage.set(pdfPageKey, key);
      if (prevPdfAssetKey && prevPdfAssetKey !== key) this.destroyCachedTexture(prevPdfAssetKey);
    }
    this.evictToBudget(key);
    this.cacheVersion++;
  }

  private evictToBudget(protectedKey: string): void {
    while (this.isOverBudget()) {
      const victim = this.pickNonVisibleEvictionVictim(protectedKey);
      if (!victim) break;
      this.destroyCachedTexture(victim);
      this.deleteLatestPdfByAsset(victim);
    }
  }

  private isOverBudget(): boolean {
    if (this.texByKey.size > this.maxCachedTextures) return true;
    return this.totalBytes > this.maxCachedBytes && this.texByKey.size > 1;
  }

  /** Never evict currently-visible textures — doing so causes immediate reload-evict flicker loops. */
  private pickNonVisibleEvictionVictim(protectedKey: string): string | null {
    for (const key of this.texByKey.keys()) {
      if (key !== protectedKey && !this.visibleKeys.has(key)) return key;
    }
    return null;
  }

  private destroyCachedTexture(key: string): void {
    const entry = this.texByKey.get(key);
    if (!entry) return;
    this.totalBytes = Math.max(0, this.totalBytes - (entry.estimatedBytes ?? 0));
    entry.texture.destroy();
    this.texByKey.delete(key);
  }

  private deleteLatestPdfByAsset(assetKey: string): void {
    for (const [pageKey, latestKey] of this.latestPdfByPage) {
      if (latestKey === assetKey) this.latestPdfByPage.delete(pageKey);
    }
  }

  clearNonLoadingStatuses(): void {
    let changed = false;
    for (const [key, status] of this.statusByKey) {
      if (status !== "loading") {
        this.statusByKey.delete(key);
        this.missingAtByKey.delete(key);
        changed = true;
      }
    }
    for (const assetKey of this.pendingPdfAssetByPage.values()) {
      if (this.statusByKey.get(assetKey) === "loading") {
        this.statusByKey.delete(assetKey);
        changed = true;
      }
    }
    this.pendingPdfAssetByPage.clear();
    if (changed) this.cacheVersion++;
  }

  evictHdrReconstructed(): boolean {
    let evicted = false;
    for (const [key, entry] of this.texByKey) {
      if (!entry.isHdrReconstructed) continue;
      this.totalBytes = Math.max(0, this.totalBytes - (entry.estimatedBytes ?? 0));
      entry.texture.destroy();
      this.texByKey.delete(key);
      evicted = true;
    }
    if (evicted) this.cacheVersion++;
    return evicted;
  }

  dispose(): void {
    for (const entry of this.texByKey.values()) entry.texture.destroy();
    this.texByKey.clear();
    this.totalBytes = 0;
    this.cacheVersion++;
    this.visibleKeys = new Set();
    this.statusByKey.clear();
    this.missingAtByKey.clear();
    this.latestPdfByPage.clear();
    this.pendingPdfAssetByPage.clear();
  }
}
