import { GLYPH_FLOATS_PER_INSTANCE, SLUG_WGSL } from "./slug-shader.ts";
import type { FrameView } from "./types.ts";
import { createPipeline } from "./webgpu-helpers.ts";
import {
  type GpuBufferLike,
  type GpuDeviceLike,
  type GpuPassLike,
  type GpuPipelineLike,
  USAGE_COPY_DST,
  USAGE_STORAGE,
} from "./webgpu-types.ts";

const INITIAL_BUFFER_BYTES = 4096;

class AppendOnlyStorageBuffer {
  buffer: GpuBufferLike;
  private uploadedLen = 0;
  private lastEpoch: bigint | null = null;
  private readonly device: GpuDeviceLike;

  constructor(device: GpuDeviceLike, initialBytes = INITIAL_BUFFER_BYTES) {
    this.device = device;
    this.buffer = this.alloc(initialBytes);
  }

  sync(data: Float32Array | Uint32Array, epoch: bigint): boolean {
    if (this.lastEpoch !== epoch || data.length < this.uploadedLen) {
      this.uploadedLen = 0;
      this.lastEpoch = epoch;
    }
    if (data.length === 0 || data.length === this.uploadedLen) {
      return false;
    }
    if (data.byteLength > this.buffer.size) {
      let next = this.buffer.size;
      while (next < data.byteLength) next *= 2;
      this.buffer.destroy();
      this.buffer = this.alloc(next);
      this.device.queue.writeBuffer(this.buffer, 0, data);
      this.uploadedLen = data.length;
      return true;
    }
    this.device.queue.writeBuffer(this.buffer, this.uploadedLen * 4, data.subarray(this.uploadedLen));
    this.uploadedLen = data.length;
    return false;
  }

  destroy(): void {
    this.buffer.destroy();
  }

  private alloc(size: number): GpuBufferLike {
    return this.device.createBuffer({ size, usage: USAGE_STORAGE | USAGE_COPY_DST });
  }
}

/** WebGPU Slug vector glyph pass (`DRAW_OP_GLYPH = 2`) with append-only curve/band storage buffers. */
export class SlugPass {
  private readonly device: GpuDeviceLike;
  private readonly uniformBuf: GpuBufferLike;
  private format: string;
  private pipeline: GpuPipelineLike;
  private glyphBuf: GpuBufferLike;
  private readonly curveBuf: AppendOnlyStorageBuffer;
  private readonly bandBuf: AppendOnlyStorageBuffer;
  private bindGroup: unknown;
  private uploadedGlyphCount = 0;
  private uploadedStaticEpoch: bigint | null = null;
  private uploadedStaticFloats = 0;

  constructor(device: GpuDeviceLike, format: string, uniformBuf: GpuBufferLike) {
    this.device = device;
    this.uniformBuf = uniformBuf;
    this.format = format;
    this.pipeline = createPipeline(device, { code: SLUG_WGSL, vs: "slug_vs", fs: "slug_fs" }, format, "straight");
    this.glyphBuf = device.createBuffer({ size: INITIAL_BUFFER_BYTES, usage: USAGE_STORAGE | USAGE_COPY_DST });
    this.curveBuf = new AppendOnlyStorageBuffer(device, INITIAL_BUFFER_BYTES);
    this.bandBuf = new AppendOnlyStorageBuffer(device, INITIAL_BUFFER_BYTES);
    this.bindGroup = this.makeBindGroup();
  }

  setTargetFormat(format: string): void {
    if (this.format === format) return;
    this.format = format;
    this.pipeline = createPipeline(this.device, { code: SLUG_WGSL, vs: "slug_vs", fs: "slug_fs" }, format, "straight");
    this.bindGroup = this.makeBindGroup();
  }

  prepare(frame: FrameView): void {
    const curveRealloc = this.curveBuf.sync(frame.slugCurves, frame.slugEpoch);
    const bandRealloc = this.bandBuf.sync(frame.slugBands, frame.slugEpoch);
    const glyphRealloc = this.syncGlyphs(frame.glyphs, frame.staticGlyphFloats ?? 0, frame.staticEpoch);
    if (curveRealloc || bandRealloc || glyphRealloc) {
      this.bindGroup = this.makeBindGroup();
    }
  }

  encode(pass: GpuPassLike, start: number, count: number): void {
    const end = Math.min(this.uploadedGlyphCount, start + count);
    if (start < 0 || start >= end) return;
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.draw(6, end - start, 0, start);
  }

  dispose(): void {
    this.glyphBuf.destroy();
    this.curveBuf.destroy();
    this.bandBuf.destroy();
  }

  private canSkipStaticGlyphs(dataLen: number, staticFloats: number, staticEpoch?: bigint): boolean {
    if (staticEpoch === undefined || staticEpoch <= 0n || this.uploadedStaticEpoch !== staticEpoch) return false;
    return staticFloats >= 0 && staticFloats <= dataLen && this.uploadedStaticFloats === staticFloats;
  }

  private syncGlyphs(glyphs: Float32Array, staticFloats: number, staticEpoch?: bigint): boolean {
    if (glyphs.length === 0) {
      this.uploadedGlyphCount = 0;
      this.uploadedStaticEpoch = staticEpoch ?? null;
      this.uploadedStaticFloats = 0;
      return false;
    }
    let reallocated = false;
    if (glyphs.byteLength > this.glyphBuf.size) {
      let next = this.glyphBuf.size;
      while (next < glyphs.byteLength) next *= 2;
      this.glyphBuf.destroy();
      this.glyphBuf = this.device.createBuffer({ size: next, usage: USAGE_STORAGE | USAGE_COPY_DST });
      reallocated = true;
    }
    if (!reallocated && this.canSkipStaticGlyphs(glyphs.length, staticFloats, staticEpoch)) {
      if (glyphs.length > staticFloats) {
        this.device.queue.writeBuffer(this.glyphBuf, staticFloats * 4, glyphs.subarray(staticFloats));
      }
    } else {
      this.device.queue.writeBuffer(this.glyphBuf, 0, glyphs);
      this.uploadedStaticEpoch = staticEpoch ?? null;
      this.uploadedStaticFloats = staticFloats;
    }
    this.uploadedGlyphCount = Math.floor(glyphs.length / GLYPH_FLOATS_PER_INSTANCE);
    return reallocated;
  }

  private makeBindGroup(): unknown {
    return this.device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuf } },
        { binding: 1, resource: { buffer: this.glyphBuf } },
        { binding: 2, resource: { buffer: this.curveBuf.buffer } },
        { binding: 3, resource: { buffer: this.bandBuf.buffer } },
      ],
    });
  }
}
