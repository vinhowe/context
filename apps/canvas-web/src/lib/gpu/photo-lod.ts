/**
 * Shared zoom-aware photo LOD bucket selection, upgrade hysteresis, and mipmapped VRAM byte
 * accounting — conceptually 1:1 with iPad Metal `PhotoLodPolicy` (`MetalImageTextureCache.swift`).
 */

const PHOTO_LOD_BUCKETS = [128, 256, 512, 1024, 2048, 4096] as const;
const DEFAULT_PHOTO_LOD_BUCKET = 1024;
const PHOTO_LOD_UPGRADE_HYSTERESIS = 1.15;
export const PHOTO_LOD_UPGRADE_DEBOUNCE_MS = 120;
export const MAX_HDR_IMAGE_DIM = 2048;
export const DEFAULT_MAX_CACHED_VRAM_BYTES = 256 * 1024 * 1024;
const DEFAULT_MAX_CONCURRENT_PHOTO_LOADS = 4;

export function photoLoadPriority(isVisibleQuad: boolean, targetPxW: number, targetPxH: number): number {
  const area = Math.max(1, targetPxW * targetPxH);
  return isVisibleQuad ? 1e12 + area : area;
}

export interface PhotoLoadTask {
  key: string;
  sha256: string;
  bucket: number;
  priority: number;
  isUpgrade: boolean;
}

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

/** Coordinates zoom-in photo LOD upgrades, priority-queued bounded decodes, and VRAM-pressure demotions. */
export class PhotoLodScheduler {
  readonly desiredBucket = new Map<string, number>();
  readonly inFlight = new Map<string, number>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly pendingLoads = new Map<string, PhotoLoadTask & { resolve: () => void; promise: Promise<void> }>();
  private readonly activeLoads = new Set<string>();
  private readonly maxConcurrent: number;
  private loadRunner: ((task: PhotoLoadTask) => Promise<void>) | null = null;

  constructor(maxConcurrent = DEFAULT_MAX_CONCURRENT_PHOTO_LOADS) {
    this.maxConcurrent = Math.max(1, maxConcurrent);
  }

  setLoadRunner(runner: (task: PhotoLoadTask) => Promise<void>): void {
    this.loadRunner = runner;
  }

  beginFrame(): void {
    this.desiredBucket.clear();
  }

  recordDesired(key: string, bucket: number): void {
    this.desiredBucket.set(key, Math.max(this.desiredBucket.get(key) ?? 0, bucket));
  }

  /** Queue a photo decode prioritized by on-screen visibility + screen area; call `flushLoads()` after frame pass. */
  enqueueLoad(task: PhotoLoadTask, flushNow = false): Promise<void> {
    const prev = this.pendingLoads.get(task.key);
    if (prev) {
      prev.bucket = task.bucket;
      prev.priority = Math.max(prev.priority, task.priority);
      if (flushNow) this.flushLoads();
      return prev.promise;
    }
    let resolve!: () => void;
    const promise = new Promise<void>((r) => {
      resolve = r;
    });
    this.pendingLoads.set(task.key, { ...task, resolve, promise });
    if (flushNow) this.flushLoads();
    return promise;
  }

  /** Start highest-priority queued photo decodes up to `maxConcurrent`. */
  flushLoads(): void {
    if (!this.loadRunner) return;
    while (this.activeLoads.size < this.maxConcurrent && this.pendingLoads.size > 0) {
      const next = this.pickHighestPriorityLoad();
      if (!next) break;
      this.pendingLoads.delete(next.key);
      this.activeLoads.add(next.key);
      void this.loadRunner(next).finally(() => {
        this.activeLoads.delete(next.key);
        next.resolve();
        this.flushLoads();
      });
    }
  }

  private pickHighestPriorityLoad(): (PhotoLoadTask & { resolve: () => void; promise: Promise<void> }) | null {
    let best: (PhotoLoadTask & { resolve: () => void; promise: Promise<void> }) | null = null;
    for (const task of this.pendingLoads.values()) {
      if (this.activeLoads.has(task.key)) continue;
      if (!best || task.priority > best.priority) best = task;
    }
    return best;
  }

  /** Prune offscreen debounce timers and queued loads that haven't started decoding. */
  prune(visibleKeys: ReadonlySet<string>, onDrop?: (key: string) => void): void {
    for (const [key, timer] of this.timers) {
      if (!visibleKeys.has(key)) {
        clearTimeout(timer);
        this.timers.delete(key);
      }
    }
    if (this.pendingLoads.size === 0) return;
    for (const [key, task] of this.pendingLoads) {
      if (!visibleKeys.has(key) && !task.isUpgrade) {
        this.pendingLoads.delete(key);
        task.resolve();
        onDrop?.(key);
      }
    }
  }

  scheduleUpgrade(opts: {
    key: string;
    targetBucket: number;
    debounceMs: number;
    run: (desired: number) => Promise<void>;
    canRun: (desired: number) => boolean;
  }): void {
    const { key, targetBucket, debounceMs } = opts;
    if ((this.inFlight.get(key) ?? 0) >= targetBucket) return;
    const execute = () => {
      this.timers.delete(key);
      const desired = this.desiredBucket.get(key) ?? targetBucket;
      if (!opts.canRun(desired) || (this.inFlight.get(key) ?? 0) >= desired) return;
      this.inFlight.set(key, desired);
      void opts.run(desired).finally(() => {
        if (this.inFlight.get(key) === desired) this.inFlight.delete(key);
      });
    };
    if (debounceMs === 0) return execute();
    if (this.timers.has(key)) return;
    this.timers.set(key, setTimeout(execute, debounceMs));
  }

  runInPlaceDemote(key: string, targetBucket: number, run: () => Promise<void>): void {
    if (this.inFlight.has(key)) return;
    this.inFlight.set(key, targetBucket);
    void run().finally(() => {
      if (this.inFlight.get(key) === targetBucket) this.inFlight.delete(key);
    });
  }

  clear(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.desiredBucket.clear();
    this.inFlight.clear();
    for (const task of this.pendingLoads.values()) task.resolve();
    this.pendingLoads.clear();
    this.activeLoads.clear();
  }
}

/** Populate genuinely-visible cache keys from `assets` referenced by on-screen quads; returns `true` if any `widget_html` is present. */
export function collectVisibleAssetKeys(args: {
  assets: readonly {
    texture_id: number;
    kind: string;
    sha256?: string | undefined;
    page_index?: number | undefined;
    data_url_hash?: number | undefined;
    data_url?: string | undefined;
  }[];
  visibleTexIds: ReadonlySet<number>;
  quadCount: number;
  latestPdfByPage: ReadonlyMap<string, string>;
  resolveSnapshotKey?: (desc: { data_url_hash?: number | undefined; data_url?: string | undefined }) => string | null;
  outKeys: Set<string>;
}): boolean {
  args.outKeys.clear();
  let hasWidgetHtml = false;
  for (const desc of args.assets) {
    if (desc.kind === "widget_html") {
      hasWidgetHtml = true;
      continue;
    }
    if (args.quadCount > 0 && !args.visibleTexIds.has(desc.texture_id)) continue;
    addVisibleKeyForAsset(desc, args.latestPdfByPage, args.resolveSnapshotKey, args.outKeys);
  }
  return hasWidgetHtml;
}

function addVisibleKeyForAsset(
  desc: {
    kind: string;
    sha256?: string | undefined;
    page_index?: number | undefined;
    data_url_hash?: number | undefined;
    data_url?: string | undefined;
  },
  latestPdfByPage: ReadonlyMap<string, string>,
  resolveSnapshotKey:
    ((d: { data_url_hash?: number | undefined; data_url?: string | undefined }) => string | null) | undefined,
  outKeys: Set<string>,
): void {
  if (desc.kind === "media_image" && desc.sha256) {
    outKeys.add(`img:${desc.sha256}`);
  } else if (desc.kind === "media_pdf_page" && desc.sha256 && desc.page_index !== undefined) {
    const pageKey = `pdf:${desc.sha256}:${desc.page_index}`;
    outKeys.add(pageKey);
    const latest = latestPdfByPage.get(pageKey);
    if (latest) outKeys.add(latest);
  } else if (desc.kind === "widget_snapshot" && resolveSnapshotKey) {
    const key = resolveSnapshotKey(desc);
    if (key) outKeys.add(key);
  }
}

export interface StaticImagePrepKey {
  readonly epoch: bigint;
  readonly assetEpoch: bigint;
  readonly quadLen: number;
  readonly cacheVer: number;
}

/** True when `frame` reuses the exact static image quad buffer and texture cache state from `prev`. */
export function matchesStaticImagePrep(
  prev: StaticImagePrepKey | null,
  frame: {
    staticEpoch?: bigint | undefined;
    imageAssetsEpoch: bigint;
    imageQuads: Float32Array;
    staticImageQuadFloats?: number | undefined;
  },
  cacheVer: number,
  hasRetryableMissing: boolean,
): boolean {
  if (hasRetryableMissing || !prev) return false;
  const staticLen = frame.staticImageQuadFloats ?? frame.imageQuads.length;
  return (
    frame.imageQuads.length === staticLen &&
    prev.epoch === frame.staticEpoch &&
    prev.assetEpoch === frame.imageAssetsEpoch &&
    prev.quadLen === frame.imageQuads.length &&
    prev.cacheVer === cacheVer
  );
}

/** Build a retained static-prep cache key when `frame` has a stable static prefix and no live HTML widgets. */
export function makeStaticImagePrepKey(
  frame: { staticEpoch?: bigint | undefined; imageAssetsEpoch: bigint; imageQuads: Float32Array },
  cacheVer: number,
  hasWidgetHtml: boolean,
): StaticImagePrepKey | null {
  if (hasWidgetHtml || !frame.staticEpoch || frame.staticEpoch <= 0n) return null;
  return { epoch: frame.staticEpoch, assetEpoch: frame.imageAssetsEpoch, quadLen: frame.imageQuads.length, cacheVer };
}

/** Schedule a debounced higher-LOD photo decode when a cached texture has not yet reached its source ceiling. */
export function maybeScheduleCachedPhotoUpgrade(opts: {
  photoLod: PhotoLodScheduler;
  key: string;
  sha256: string;
  hit: { reachedCeiling?: boolean | undefined; lodBucket?: number | undefined };
  targetPxW: number;
  targetPxH: number;
  maxDim: number;
  debounceMs: number;
  isActive: () => boolean;
  getCached: () => { reachedCeiling?: boolean | undefined; lodBucket?: number | undefined } | undefined;
}): void {
  if (opts.hit.reachedCeiling !== false) return;
  const upgradeBucket = upgradePhotoLodBucketIfNeeded({
    currentBucket: opts.hit.lodBucket ?? opts.maxDim,
    reachedCeiling: false,
    targetPxW: opts.targetPxW,
    targetPxH: opts.targetPxH,
    maxDim: opts.maxDim,
  });
  if (upgradeBucket === null) return;
  opts.photoLod.recordDesired(opts.key, upgradeBucket);
  opts.photoLod.scheduleUpgrade({
    key: opts.key,
    targetBucket: upgradeBucket,
    debounceMs: opts.debounceMs,
    canRun: (desired) => {
      const cur = opts.getCached();
      return opts.isActive() && Boolean(cur && !cur.reachedCeiling && desired > (cur.lodBucket ?? opts.maxDim));
    },
    run: (bucket) =>
      opts.photoLod.enqueueLoad(
        { key: opts.key, sha256: opts.sha256, bucket, priority: bucket * bucket, isUpgrade: true },
        true,
      ),
  });
}

/** Demote one oversized visible cached photo when GPU texture memory exceeds budget. */
export function maybeDemoteOversizedVisiblePhoto(opts: {
  photoLod: PhotoLodScheduler;
  isOverByteBudget: boolean;
  pickOversized: (args: {
    desiredBuckets: ReadonlyMap<string, number>;
    inFlight: ReadonlyMap<string, number>;
    protectedKey: string;
  }) => { key: string; targetBucket: number } | null;
  protectedKey: string;
}): void {
  if (!opts.isOverByteBudget) return;
  const victim = opts.pickOversized({
    desiredBuckets: opts.photoLod.desiredBucket,
    inFlight: opts.photoLod.inFlight,
    protectedKey: opts.protectedKey,
  });
  if (!victim) return;
  const task = {
    key: victim.key,
    sha256: victim.key.slice(4),
    bucket: victim.targetBucket,
    priority: 1e15,
    isUpgrade: true,
  };
  opts.photoLod.runInPlaceDemote(victim.key, victim.targetBucket, () => opts.photoLod.enqueueLoad(task, true));
}
