import { makeImageTextureBindGroup, type ResolvedSlot } from "./image-assets.ts";
import { IMAGE_STATE_TEXTURE } from "./image-shader.ts";
import { isFullUvRect, type LiveDrawableUvRect, uvRectCovers } from "./live-drawable-slice.ts";
import { TEX_USAGE_COPY_DST, TEX_USAGE_RENDER_TARGET, TEX_USAGE_SAMPLED } from "./webgpu-helpers.ts";
import type { GpuDeviceLike, GpuPipelineLike, GpuTextureLike } from "./webgpu-types.ts";

const MAX_LIVE_FRAME_TEXTURES = 16;

interface FrameTextureSlot {
  texture: GpuTextureLike;
  bindGroup: unknown;
  width: number;
  height: number;
}

interface DetailTextureSlot extends FrameTextureSlot {
  uvRect: LiveDrawableUvRect;
}

interface LiveFrameTextureEntry {
  base: FrameTextureSlot | null;
  detail: DetailTextureSlot | null;
  seq: number;
}

function closeVideoFrame(videoFrame: VideoFrame): void {
  try {
    videoFrame.close();
  } catch {
    // Ignore close errors on already-closed or detached VideoFrames.
  }
}

function destroyEntryTextures(entry: LiveFrameTextureEntry): void {
  entry.base?.texture.destroy();
  entry.base = null;
  entry.detail?.texture.destroy();
  entry.detail = null;
}

function resolveDetailOrBase(
  entry: LiveFrameTextureEntry,
  visibleUv: LiveDrawableUvRect | undefined,
  allowUncoveredDetail: boolean,
): ResolvedSlot | null {
  if (!entry.detail) {
    return entry.base
      ? { state: IMAGE_STATE_TEXTURE, bindGroup: entry.base.bindGroup, liveTexture: entry.base.texture }
      : null;
  }
  if (!visibleUv || uvRectCovers(entry.detail.uvRect, visibleUv)) {
    return {
      state: IMAGE_STATE_TEXTURE,
      bindGroup: entry.detail.bindGroup,
      uvRect: entry.detail.uvRect,
      liveTexture: entry.detail.texture,
    };
  }
  if (entry.base) {
    return { state: IMAGE_STATE_TEXTURE, bindGroup: entry.base.bindGroup, liveTexture: entry.base.texture };
  }
  return allowUncoveredDetail
    ? {
        state: IMAGE_STATE_TEXTURE,
        bindGroup: entry.detail.bindGroup,
        uvRect: entry.detail.uvRect,
        liveTexture: entry.detail.texture,
      }
    : null;
}

/**
 * Manages live WebGPU textures fed by Electron offscreen `WebContents` zero-copy `sharedTexture`
 * `VideoFrame` uploads (`IOSurface` / `DXGI` / `DMA-BUF`). Retains the last full-frame `base`
 * texture alongside any deep-zoom cropped `detail` slice so zooming out never smears border pixels.
 */
export class LiveFrameTexturePool {
  private readonly device: GpuDeviceLike;
  private pipeline: GpuPipelineLike;
  private readonly sampler: unknown;
  private readonly maxDim: number;
  private readonly entries = new Map<string, LiveFrameTextureEntry>();
  private onDirty: (() => void) | undefined;
  private disposed = false;
  private videoUploads = 0;
  private failedUploads = 0;
  private lastUploadError: string | null = null;

  constructor(opts: { device: GpuDeviceLike; pipeline: GpuPipelineLike; sampler: unknown; maxDim: number }) {
    this.device = opts.device;
    this.pipeline = opts.pipeline;
    this.sampler = opts.sampler;
    this.maxDim = opts.maxDim;
  }

  rebindPipeline(pipeline: GpuPipelineLike): void {
    this.pipeline = pipeline;
    for (const entry of this.entries.values()) {
      if (entry.base) {
        entry.base.bindGroup = makeImageTextureBindGroup(this.device, pipeline, this.sampler, entry.base.texture);
      }
      if (entry.detail) {
        entry.detail.bindGroup = makeImageTextureBindGroup(this.device, pipeline, this.sampler, entry.detail.texture);
      }
    }
  }

  setOnDirty(cb: (() => void) | undefined): void {
    this.onDirty = cb;
  }

  /** Zero-copy GPU-to-GPU upload from an Electron `sharedTexture` `VideoFrame` (IOSurface / DXGI / DMA-BUF). */
  uploadVideoFrame(frameId: string, videoFrame: VideoFrame, seq: number, uvRect?: LiveDrawableUvRect): boolean {
    let createdEntry = false;
    try {
      const dims = this.readFrameDims(videoFrame);
      if (this.disposed || !dims) return false;
      const existing = this.entries.get(frameId);
      if (existing && seq < existing.seq) return false;
      createdEntry = !existing;
      const entry = this.touchOrCreateEntry(frameId, existing);
      this.commitVideoFrame(entry, videoFrame, { width: dims.width, height: dims.height, uvRect });
      entry.seq = seq;
      this.videoUploads += 1;
      this.onDirty?.();
      return true;
    } catch (err: unknown) {
      if (createdEntry) this.deleteIfEmpty(frameId);
      this.failedUploads += 1;
      this.lastUploadError = err instanceof Error ? err.message : String(err);
      return false;
    } finally {
      closeVideoFrame(videoFrame);
    }
  }

  private readFrameDims(videoFrame: VideoFrame): { width: number; height: number } | null {
    const width = videoFrame.displayWidth || videoFrame.codedWidth;
    const height = videoFrame.displayHeight || videoFrame.codedHeight;
    return this.isValidDims(width, height) ? { width, height } : null;
  }

  private deleteIfEmpty(frameId: string): void {
    const current = this.entries.get(frameId);
    if (current && !current.base && !current.detail) this.entries.delete(frameId);
  }

  private commitVideoFrame(
    entry: LiveFrameTextureEntry,
    videoFrame: VideoFrame,
    meta: { width: number; height: number; uvRect?: LiveDrawableUvRect | undefined },
  ): void {
    const isFull = !meta.uvRect || isFullUvRect(meta.uvRect);
    const prevSlot = isFull ? entry.base : entry.detail;
    const { slot, fresh } = this.acquireTextureSlot(prevSlot, meta.width, meta.height);
    try {
      this.device.queue.copyExternalImageToTexture({ source: videoFrame }, { texture: slot.texture }, [
        meta.width,
        meta.height,
      ]);
    } catch (err: unknown) {
      if (fresh) slot.texture.destroy();
      throw err;
    }
    if (fresh) prevSlot?.texture.destroy();
    if (isFull) {
      entry.base = slot;
      entry.detail?.texture.destroy();
      entry.detail = null;
    } else if (meta.uvRect) {
      entry.detail = { ...slot, uvRect: meta.uvRect };
    }
  }

  stats(): {
    activeCount: number;
    videoUploads: number;
    failedUploads: number;
    lastUploadError: string | null;
  } {
    return {
      activeCount: this.entries.size,
      videoUploads: this.videoUploads,
      failedUploads: this.failedUploads,
      lastUploadError: this.lastUploadError,
    };
  }

  private isValidDims(width: number, height: number): boolean {
    return width > 0 && height > 0 && width <= this.maxDim && height <= this.maxDim;
  }

  resolve(
    frameId: string | undefined,
    visibleUv?: LiveDrawableUvRect,
    allowUncoveredDetail = true,
  ): ResolvedSlot | null {
    if (this.disposed || !frameId) return null;
    const entry = this.entries.get(frameId);
    if (!entry) return null;
    this.entries.delete(frameId);
    this.entries.set(frameId, entry);
    return resolveDetailOrBase(entry, visibleUv, allowUncoveredDetail);
  }

  retainOnly(activeIds: ReadonlySet<string>): void {
    for (const [id, entry] of this.entries) {
      if (activeIds.has(id)) continue;
      destroyEntryTextures(entry);
      this.entries.delete(id);
    }
  }

  evict(frameId: string): void {
    const entry = this.entries.get(frameId);
    if (!entry) return;
    destroyEntryTextures(entry);
    this.entries.delete(frameId);
    this.onDirty?.();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const entry of this.entries.values()) destroyEntryTextures(entry);
    this.entries.clear();
  }

  private touchOrCreateEntry(frameId: string, existing: LiveFrameTextureEntry | undefined): LiveFrameTextureEntry {
    if (existing) {
      this.entries.delete(frameId);
      this.entries.set(frameId, existing);
      return existing;
    }
    const entry: LiveFrameTextureEntry = { base: null, detail: null, seq: -1 };
    this.entries.set(frameId, entry);
    for (const [oldId, oldEntry] of this.entries) {
      if (this.entries.size <= MAX_LIVE_FRAME_TEXTURES) break;
      destroyEntryTextures(oldEntry);
      this.entries.delete(oldId);
    }
    return entry;
  }

  private acquireTextureSlot(
    existing: FrameTextureSlot | null,
    width: number,
    height: number,
  ): { slot: FrameTextureSlot; fresh: boolean } {
    if (existing?.width === width && existing.height === height) return { slot: existing, fresh: false };
    const texture = this.device.createTexture({
      size: [width, height],
      format: "rgba8unorm",
      usage: TEX_USAGE_SAMPLED | TEX_USAGE_COPY_DST | TEX_USAGE_RENDER_TARGET,
    });
    try {
      const bindGroup = makeImageTextureBindGroup(this.device, this.pipeline, this.sampler, texture);
      return { slot: { texture, bindGroup, width, height }, fresh: true };
    } catch (err: unknown) {
      texture.destroy();
      throw err;
    }
  }
}
