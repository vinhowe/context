import type { LiveAppFrameBitmap } from "../live-frames.ts";
import { makeImageTextureBindGroup, type ResolvedSlot } from "./image-assets.ts";
import { IMAGE_STATE_TEXTURE } from "./image-shader.ts";
import { TEX_USAGE_COPY_DST, TEX_USAGE_SAMPLED } from "./webgpu-helpers.ts";
import type { GpuDeviceLike, GpuPipelineLike, GpuTextureLike } from "./webgpu-types.ts";

const MAX_LIVE_FRAME_TEXTURES = 16;

interface LiveFrameTextureEntry {
  texture: GpuTextureLike;
  bindGroup: unknown;
  width: number;
  height: number;
  seq: number;
}

/**
 * Manages live `bgra8unorm` WebGPU textures fed by Electron offscreen `WebContents` paint events.
 * Zero CPU byte-swapping: `NativeImage.toBitmap()` BGRA bytes upload directly via `writeTexture`.
 */
export class LiveFrameTexturePool {
  private readonly device: GpuDeviceLike;
  private readonly pipeline: GpuPipelineLike;
  private readonly sampler: unknown;
  private readonly maxDim: number;
  private readonly textureFormat: "bgra8unorm" | "bgra8unorm-srgb";
  private readonly entries = new Map<string, LiveFrameTextureEntry>();
  private onDirty: (() => void) | undefined;
  private disposed = false;

  constructor(opts: {
    device: GpuDeviceLike;
    pipeline: GpuPipelineLike;
    sampler: unknown;
    maxDim: number;
    isLinear?: boolean | undefined;
  }) {
    this.device = opts.device;
    this.pipeline = opts.pipeline;
    this.sampler = opts.sampler;
    this.maxDim = opts.maxDim;
    this.textureFormat = opts.isLinear ? "bgra8unorm-srgb" : "bgra8unorm";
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
    const entry = this.ensureTextureEntry(frameId, width, height, existing);
    const bytes = bgra.byteLength === expectedBytes ? bgra : bgra.subarray(0, expectedBytes);
    this.device.queue.writeTexture({ texture: entry.texture }, bytes, { bytesPerRow: width * 4 }, [width, height]);
    entry.seq = seq;
    this.onDirty?.();
    return true;
  }

  private isValidFrame(frame: LiveAppFrameBitmap): boolean {
    const { width, height, bgra } = frame;
    return (
      width > 0 && height > 0 && width <= this.maxDim && height <= this.maxDim && bgra.byteLength >= width * height * 4
    );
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
    width: number,
    height: number,
    existing: LiveFrameTextureEntry | undefined,
  ): LiveFrameTextureEntry {
    if (existing?.width === width && existing.height === height) {
      this.entries.delete(frameId);
      this.entries.set(frameId, existing);
      return existing;
    }
    existing?.texture.destroy();
    const texture = this.device.createTexture({
      size: [width, height],
      format: this.textureFormat,
      usage: TEX_USAGE_SAMPLED | TEX_USAGE_COPY_DST,
    });
    const entry: LiveFrameTextureEntry = {
      texture,
      bindGroup: makeImageTextureBindGroup(this.device, this.pipeline, this.sampler, texture),
      width,
      height,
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
