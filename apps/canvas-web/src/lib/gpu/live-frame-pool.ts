import type { LiveAppFrameBitmap } from "../live-frames.ts";
import { makeImageTextureBindGroup, type ResolvedSlot } from "./image-assets.ts";
import { IMAGE_STATE_TEXTURE } from "./image-shader.ts";
import { TEX_USAGE_COPY_DST, TEX_USAGE_RENDER_TARGET, TEX_USAGE_SAMPLED } from "./webgpu-helpers.ts";
import type { GpuDeviceLike, GpuPipelineLike, GpuTextureLike } from "./webgpu-types.ts";

const MAX_LIVE_FRAME_TEXTURES = 16;

interface LiveFrameTextureEntry {
  texture: GpuTextureLike;
  bindGroup: unknown;
  width: number;
  height: number;
  format: "bgra8unorm" | "rgba8unorm";
  seq: number;
}

/**
 * Manages live WebGPU textures fed by Electron offscreen `WebContents` paint events.
 * Supports zero-copy GPU `VideoFrame` uploads (`useSharedTexture`) and raw BGRA fallback.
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
  private bitmapUploads = 0;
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
      entry.bindGroup = makeImageTextureBindGroup(this.device, pipeline, this.sampler, entry.texture);
    }
  }

  setOnDirty(cb: (() => void) | undefined): void {
    this.onDirty = cb;
  }

  uploadFrame(frame: LiveAppFrameBitmap): boolean {
    if (this.disposed || !this.isValidFrame(frame)) return false;
    const { frameId, width, height, bgra, seq } = frame;
    const existing = this.entries.get(frameId);
    if (existing && seq < existing.seq) return false;

    const expectedBytes = width * height * 4;
    const entry = this.ensureTextureEntry(frameId, { width, height, format: "bgra8unorm" }, existing);
    const bytes = bgra.byteLength === expectedBytes ? bgra : bgra.subarray(0, expectedBytes);
    this.device.queue.writeTexture({ texture: entry.texture }, bytes, { bytesPerRow: width * 4 }, [width, height]);
    entry.seq = seq;
    this.bitmapUploads += 1;
    this.onDirty?.();
    return true;
  }

  /** Zero-copy GPU-to-GPU upload from an Electron `sharedTexture` `VideoFrame` (IOSurface / DXGI / DMA-BUF). */
  uploadVideoFrame(frameId: string, videoFrame: VideoFrame, seq: number): boolean {
    try {
      const width = videoFrame.displayWidth || videoFrame.codedWidth;
      const height = videoFrame.displayHeight || videoFrame.codedHeight;
      if (this.disposed || !this.isValidDims(width, height)) return false;
      const existing = this.entries.get(frameId);
      if (existing && seq < existing.seq) return false;
      const entry = this.ensureTextureEntry(frameId, { width, height, format: "rgba8unorm" }, existing);
      this.device.queue.copyExternalImageToTexture({ source: videoFrame }, { texture: entry.texture }, [width, height]);
      entry.seq = seq;
      this.videoUploads += 1;
      this.onDirty?.();
      return true;
    } catch (err: unknown) {
      this.failedUploads += 1;
      this.lastUploadError = err instanceof Error ? err.message : String(err);
      return false;
    } finally {
      videoFrame.close();
    }
  }

  stats(): {
    activeCount: number;
    videoUploads: number;
    bitmapUploads: number;
    failedUploads: number;
    lastUploadError: string | null;
  } {
    return {
      activeCount: this.entries.size,
      videoUploads: this.videoUploads,
      bitmapUploads: this.bitmapUploads,
      failedUploads: this.failedUploads,
      lastUploadError: this.lastUploadError,
    };
  }

  private isValidDims(width: number, height: number): boolean {
    return width > 0 && height > 0 && width <= this.maxDim && height <= this.maxDim;
  }

  private isValidFrame(frame: LiveAppFrameBitmap): boolean {
    return this.isValidDims(frame.width, frame.height) && frame.bgra.byteLength >= frame.width * frame.height * 4;
  }

  resolve(frameId: string | undefined): ResolvedSlot | null {
    if (this.disposed || !frameId) return null;
    const entry = this.entries.get(frameId);
    if (!entry) return null;
    this.entries.delete(frameId);
    this.entries.set(frameId, entry);
    return { state: IMAGE_STATE_TEXTURE, bindGroup: entry.bindGroup };
  }

  retainOnly(activeIds: ReadonlySet<string>): void {
    for (const [id, entry] of this.entries) {
      if (activeIds.has(id)) continue;
      entry.texture.destroy();
      this.entries.delete(id);
    }
  }

  evict(frameId: string): void {
    const entry = this.entries.get(frameId);
    if (!entry) return;
    entry.texture.destroy();
    this.entries.delete(frameId);
    this.onDirty?.();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const entry of this.entries.values()) entry.texture.destroy();
    this.entries.clear();
  }

  private ensureTextureEntry(
    frameId: string,
    spec: { width: number; height: number; format: "bgra8unorm" | "rgba8unorm" },
    existing: LiveFrameTextureEntry | undefined,
  ): LiveFrameTextureEntry {
    const { width, height, format } = spec;
    if (existing?.width === width && existing.height === height && existing.format === format) {
      this.entries.delete(frameId);
      this.entries.set(frameId, existing);
      return existing;
    }
    existing?.texture.destroy();
    const usage =
      format === "rgba8unorm"
        ? TEX_USAGE_SAMPLED | TEX_USAGE_COPY_DST | TEX_USAGE_RENDER_TARGET
        : TEX_USAGE_SAMPLED | TEX_USAGE_COPY_DST;
    const texture = this.device.createTexture({
      size: [width, height],
      format,
      usage,
    });
    const entry: LiveFrameTextureEntry = {
      texture,
      bindGroup: makeImageTextureBindGroup(this.device, this.pipeline, this.sampler, texture),
      width,
      height,
      format,
      seq: -1,
    };
    this.entries.set(frameId, entry);
    for (const [oldId, oldEntry] of this.entries) {
      if (this.entries.size <= MAX_LIVE_FRAME_TEXTURES) break;
      oldEntry.texture.destroy();
      this.entries.delete(oldId);
    }
    return entry;
  }
}
