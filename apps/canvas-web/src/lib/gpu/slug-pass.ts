import { GLYPH_FLOATS_PER_INSTANCE, SLUG_WGSL } from "./slug-shader.ts";
import type { FrameView } from "./types.ts";
import { createBindGroup, createPipeline, GrowableGpuBuffer } from "./webgpu-helpers.ts";
import type { GpuBufferLike, GpuDeviceLike, GpuPassLike, GpuPipelineLike } from "./webgpu-types.ts";

const INITIAL_BUFFER_BYTES = 4096;

/** WebGPU Slug vector glyph pass (`DRAW_OP_GLYPH = 2`) with append-only curve/band storage buffers. */
export class SlugPass {
  private readonly device: GpuDeviceLike;
  private readonly uniformBuf: GpuBufferLike;
  private format: string;
  private pipeline: GpuPipelineLike;
  private readonly glyphBuf: GrowableGpuBuffer;
  private readonly curveBuf: GrowableGpuBuffer;
  private readonly bandBuf: GrowableGpuBuffer;
  private bindGroup: unknown;
  private uploadedGlyphCount = 0;

  constructor(device: GpuDeviceLike, format: string, uniformBuf: GpuBufferLike) {
    this.device = device;
    this.uniformBuf = uniformBuf;
    this.format = format;
    this.pipeline = this.makePipeline(format);
    this.glyphBuf = new GrowableGpuBuffer(device, INITIAL_BUFFER_BYTES);
    this.curveBuf = new GrowableGpuBuffer(device, INITIAL_BUFFER_BYTES);
    this.bandBuf = new GrowableGpuBuffer(device, INITIAL_BUFFER_BYTES);
    this.bindGroup = this.makeBindGroup();
  }

  setTargetFormat(format: string): void {
    if (this.format === format) return;
    this.format = format;
    this.pipeline = this.makePipeline(format);
    this.bindGroup = this.makeBindGroup();
  }

  prepare(frame: FrameView): void {
    const curveRealloc = this.curveBuf.uploadAppendOnly(frame.slugCurves, frame.slugEpoch);
    const bandRealloc = this.bandBuf.uploadAppendOnly(frame.slugBands, frame.slugEpoch);
    const glyphRealloc = this.glyphBuf.uploadRetained(frame.glyphs, frame.staticGlyphFloats ?? 0, frame.staticEpoch);
    this.uploadedGlyphCount = Math.floor(frame.glyphs.length / GLYPH_FLOATS_PER_INSTANCE);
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

  private makePipeline(format: string): GpuPipelineLike {
    return createPipeline(this.device, { code: SLUG_WGSL, vs: "slug_vs", fs: "slug_fs" }, format, "straight");
  }

  private makeBindGroup(): unknown {
    return createBindGroup(this.device, this.pipeline, [
      { buffer: this.uniformBuf },
      { buffer: this.glyphBuf.buffer },
      { buffer: this.curveBuf.buffer },
      { buffer: this.bandBuf.buffer },
    ]);
  }
}
