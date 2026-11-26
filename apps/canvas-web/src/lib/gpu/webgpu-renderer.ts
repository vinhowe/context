import { COMPOSITE_WGSL, RETICLE_WGSL } from "./reticle-shader";
import { GRID_WGSL, INK_WGSL, RECT_WGSL } from "./shaders";
import { type FrameView, INK_FLOATS_PER_BATCH, RECT_FLOATS_PER_INSTANCE, type SurfaceRenderer } from "./types";
import {
  createPipeline,
  DynamicStorageBuffer,
  TEX_USAGE_RENDER_TARGET,
  TEX_USAGE_SAMPLED,
  USAGE_COPY_DST,
  USAGE_STORAGE,
  USAGE_UNIFORM,
} from "./webgpu-helpers";
import type {
  GpuBufferLike,
  GpuCanvasContextLike,
  GpuCommandEncoderLike,
  GpuDeviceLike,
  GpuPassLike,
  GpuPipelineLike,
  GpuRuntime,
  GpuTextureLike,
} from "./webgpu-types";

class WebGpuSurfaceRenderer implements SurfaceRenderer {
  readonly backend = "webgpu" as const;
  private uniformBuf: GpuBufferLike;
  private reticleBuf: GpuBufferLike;
  private compositeBuf: GpuBufferLike;
  private uniformScratch = new Float32Array(8);
  private reticleScratch = new Float32Array(8);
  private compositeScratch = new Float32Array(8 * 16);
  private gridPipeline: GpuPipelineLike;
  private rectPipeline: GpuPipelineLike;
  private inkPipeline: GpuPipelineLike;
  private reticlePipeline: GpuPipelineLike;
  private compositePipeline: GpuPipelineLike;
  private sampler: unknown;
  private gridBindGroup: unknown;
  private reticleBindGroup: unknown;
  private scratchTexture: GpuTextureLike | null = null;
  private scratchView: unknown = null;
  private compositeBindGroup: unknown = null;
  private rectStore: DynamicStorageBuffer;
  private inkStore: DynamicStorageBuffer;

  constructor(
    private canvas: HTMLCanvasElement,
    private ctx: GpuCanvasContextLike,
    private device: GpuDeviceLike,
    private format: string,
  ) {
    this.uniformBuf = device.createBuffer({ size: 32, usage: USAGE_UNIFORM | USAGE_COPY_DST });
    this.reticleBuf = device.createBuffer({ size: 32, usage: USAGE_UNIFORM | USAGE_COPY_DST });
    this.compositeBuf = device.createBuffer({
      size: this.compositeScratch.byteLength,
      usage: USAGE_STORAGE | USAGE_COPY_DST,
    });
    this.sampler = device.createSampler({ magFilter: "nearest", minFilter: "nearest" });
    this.gridPipeline = createPipeline(device, GRID_WGSL, format, "none");
    this.rectPipeline = createPipeline(device, RECT_WGSL, format, "straight");
    this.inkPipeline = createPipeline(device, INK_WGSL, format, "straight");
    this.reticlePipeline = createPipeline(device, RETICLE_WGSL, format, "straight");
    this.compositePipeline = createPipeline(device, COMPOSITE_WGSL, format, "premult");

    this.gridBindGroup = device.createBindGroup({
      layout: this.gridPipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.uniformBuf } }],
    });
    this.reticleBindGroup = device.createBindGroup({
      layout: this.reticlePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuf } },
        { binding: 1, resource: { buffer: this.reticleBuf } },
      ],
    });
    this.rectStore = new DynamicStorageBuffer(device, this.rectPipeline, this.uniformBuf);
    this.inkStore = new DynamicStorageBuffer(device, this.inkPipeline, this.uniformBuf);
  }

  render(frame: FrameView): void {
    const pixelW = Math.max(1, Math.round(frame.viewportW * frame.dpr));
    const pixelH = Math.max(1, Math.round(frame.viewportH * frame.dpr));
    if (this.canvas.width !== pixelW || this.canvas.height !== pixelH) {
      this.canvas.width = pixelW;
      this.canvas.height = pixelH;
    }

    this.uploadFrameUniforms(frame);
    if (this.uploadCompositeEntries(frame)) this.ensureScratch(pixelW, pixelH);

    const mainView = this.ctx.getCurrentTexture().createView();
    const encoder = this.device.createCommandEncoder();
    let pass = this.beginMainPass(encoder, mainView, "clear");

    pass.setPipeline(this.gridPipeline);
    pass.setBindGroup(0, this.gridBindGroup);
    pass.draw(3);

    const rectCount = Math.floor(frame.rects.length / RECT_FLOATS_PER_INSTANCE);
    if (rectCount > 0) {
      pass.setPipeline(this.rectPipeline);
      pass.setBindGroup(0, this.rectStore.bindGroup);
      pass.draw(6, rectCount);
    }

    pass = this.encodeInkBatches(encoder, mainView, pass, frame.inkBatches);

    if (frame.reticle) {
      pass.setPipeline(this.reticlePipeline);
      pass.setBindGroup(0, this.reticleBindGroup);
      pass.draw(6);
    }

    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }

  dispose(): void {
    this.uniformBuf.destroy();
    this.reticleBuf.destroy();
    this.compositeBuf.destroy();
    this.scratchTexture?.destroy();
    this.rectStore.destroy();
    this.inkStore.destroy();
    this.device.destroy();
  }

  private uploadFrameUniforms(frame: FrameView): void {
    this.uniformScratch[0] = frame.originX;
    this.uniformScratch[1] = frame.originY;
    this.uniformScratch[2] = frame.viewportW;
    this.uniformScratch[3] = frame.viewportH;
    this.uniformScratch[4] = frame.zoom;
    this.uniformScratch[5] = frame.dpr;
    this.uniformScratch[6] = frame.isDark ? 1 : 0;
    this.uniformScratch[7] = 0;
    this.device.queue.writeBuffer(this.uniformBuf, 0, this.uniformScratch);
    this.rectStore.upload(frame.rects);
    this.inkStore.upload(frame.inkSegments);

    if (frame.reticle) {
      this.reticleScratch[0] = frame.reticle.x;
      this.reticleScratch[1] = frame.reticle.y;
      this.reticleScratch[2] = frame.reticle.radius;
      this.reticleScratch[3] = frame.reticle.kind === "pen" ? 1 : 2;
      this.reticleScratch[4] = frame.reticle.r;
      this.reticleScratch[5] = frame.reticle.g;
      this.reticleScratch[6] = frame.reticle.b;
      this.reticleScratch[7] = frame.reticle.a;
      this.device.queue.writeBuffer(this.reticleBuf, 0, this.reticleScratch);
    }
  }

  private uploadCompositeEntries(frame: FrameView): boolean {
    const batches = frame.inkBatches;
    let compIdx = 0;
    for (let i = 0; i + INK_FLOATS_PER_BATCH <= batches.length; i += INK_FLOATS_PER_BATCH) {
      const opacity = batches[i + 2] ?? 1;
      if (opacity >= 0.999) continue;
      const needed = (compIdx + 1) * 8;
      if (needed > this.compositeScratch.length) {
        const next = new Float32Array(this.compositeScratch.length * 2);
        next.set(this.compositeScratch);
        this.compositeScratch = next;
        this.compositeBuf.destroy();
        this.compositeBuf = this.device.createBuffer({
          size: this.compositeScratch.byteLength,
          usage: USAGE_STORAGE | USAGE_COPY_DST,
        });
        this.compositeBindGroup = null;
      }
      const off = compIdx * 8;
      this.compositeScratch[off] = batches[i + 3] ?? 0;
      this.compositeScratch[off + 1] = batches[i + 4] ?? 0;
      this.compositeScratch[off + 2] = batches[i + 5] ?? 0;
      this.compositeScratch[off + 3] = batches[i + 6] ?? 0;
      this.compositeScratch[off + 4] = frame.viewportW;
      this.compositeScratch[off + 5] = frame.viewportH;
      this.compositeScratch[off + 6] = opacity;
      this.compositeScratch[off + 7] = 0;
      compIdx++;
    }
    if (compIdx > 0) {
      this.device.queue.writeBuffer(this.compositeBuf, 0, this.compositeScratch.subarray(0, compIdx * 8));
    }
    return compIdx > 0;
  }

  private ensureScratch(pixelW: number, pixelH: number): void {
    if (this.scratchTexture?.width === pixelW && this.scratchTexture.height === pixelH && this.compositeBindGroup) {
      return;
    }
    this.scratchTexture?.destroy();
    this.scratchTexture = this.device.createTexture({
      size: [pixelW, pixelH],
      format: this.format,
      usage: TEX_USAGE_RENDER_TARGET | TEX_USAGE_SAMPLED,
    });
    this.scratchView = this.scratchTexture.createView();
    this.compositeBindGroup = this.device.createBindGroup({
      layout: this.compositePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.compositeBuf } },
        { binding: 1, resource: this.scratchView },
        { binding: 2, resource: this.sampler },
      ],
    });
  }

  private beginMainPass(encoder: GpuCommandEncoderLike, view: unknown, loadOp: "clear" | "load"): GpuPassLike {
    return encoder.beginRenderPass({
      colorAttachments: [
        {
          view,
          loadOp,
          storeOp: "store",
          clearValue: { r: 0.02, g: 0.02, b: 0.03, a: 1 },
        },
      ],
    });
  }

  private encodeInkBatches(
    encoder: GpuCommandEncoderLike,
    mainView: unknown,
    initialPass: GpuPassLike,
    batches: Float32Array,
  ): GpuPassLike {
    let pass = initialPass;
    let compIdx = 0;
    for (let i = 0; i + INK_FLOATS_PER_BATCH <= batches.length; i += INK_FLOATS_PER_BATCH) {
      const startSeg = Math.round(batches[i] ?? 0);
      const segCount = Math.round(batches[i + 1] ?? 0);
      const opacity = batches[i + 2] ?? 1;
      if (segCount <= 0) continue;

      if (opacity >= 0.999) {
        pass.setPipeline(this.inkPipeline);
        pass.setBindGroup(0, this.inkStore.bindGroup);
        pass.draw(6, segCount, 0, startSeg);
        continue;
      }

      const idx = compIdx++;
      if (!this.scratchView || !this.compositeBindGroup) continue;
      pass.end();

      const scratchPass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: this.scratchView,
            loadOp: "clear",
            storeOp: "store",
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
          },
        ],
      });
      scratchPass.setPipeline(this.inkPipeline);
      scratchPass.setBindGroup(0, this.inkStore.bindGroup);
      scratchPass.draw(6, segCount, 0, startSeg);
      scratchPass.end();

      pass = this.beginMainPass(encoder, mainView, "load");
      pass.setPipeline(this.compositePipeline);
      pass.setBindGroup(0, this.compositeBindGroup);
      pass.draw(6, 1, 0, idx);
    }
    return pass;
  }
}

/** Attempt to initialize WebGPU on the canvas; returns `null` if unavailable. */
export async function tryCreateWebGpuRenderer(canvas: HTMLCanvasElement): Promise<SurfaceRenderer | null> {
  const gpu = (navigator as unknown as { gpu?: GpuRuntime }).gpu;
  if (!gpu) return null;
  try {
    const adapter = await gpu.requestAdapter();
    if (!adapter) return null;
    const device = await adapter.requestDevice();
    const ctx = canvas.getContext("webgpu") as unknown as GpuCanvasContextLike | null;
    if (!ctx) return null;
    const format = gpu.getPreferredCanvasFormat();
    ctx.configure({ device, format, alphaMode: "opaque" });
    return new WebGpuSurfaceRenderer(canvas, ctx, device, format);
  } catch (err: unknown) {
    console.warn("[canvas-web] WebGPU init failed, using Canvas 2D fallback:", err);
    return null;
  }
}
