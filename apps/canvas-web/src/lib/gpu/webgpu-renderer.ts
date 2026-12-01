import type { LiveAppFrameBitmap } from "../live-frames";
import type { WidgetHtmlSource } from "./html-in-canvas";
import { ImagePass, type ImagePassOptions } from "./image-pass";
import { COMPOSITE_WGSL, RETICLE_WGSL } from "./reticle-shader";
import { GRID_WGSL, INK_WGSL, RECT_WGSL } from "./shaders";
import { SlugPass } from "./slug-pass";
import {
  DRAW_OP_FLOATS,
  DRAW_OP_GLYPH,
  DRAW_OP_IMAGE,
  DRAW_OP_INK,
  DRAW_OP_RECT,
  type FrameView,
  type MediaRenderContext,
  type SurfaceRenderer,
} from "./types";
import {
  beginColorPass,
  createPipeline,
  decodeDrawOp,
  DynamicStorageBuffer,
  InkCompositePass,
  USAGE_COPY_DST,
  USAGE_UNIFORM,
  writeFrameUniforms,
} from "./webgpu-helpers";
import {
  configureOverlaySurface,
  reconfigureSurfaceToneMapping,
  requestWebGpuSurface,
  resolveDisplayHdrHeadroom,
  type SurfaceColorConfig,
  watchDisplayDynamicRange,
} from "./webgpu-surface";
import type {
  GpuBufferLike,
  GpuCanvasContextLike,
  GpuCommandEncoderLike,
  GpuDeviceLike,
  GpuPassLike,
  GpuPipelineLike,
} from "./webgpu-types";

class WebGpuSurfaceRenderer implements SurfaceRenderer {
  readonly backend = "webgpu" as const;
  private uniformBuf: GpuBufferLike;
  private reticleBuf: GpuBufferLike;
  private uniformScratch = new Float32Array(8);
  private reticleScratch = new Float32Array(8);
  private gridPipeline: GpuPipelineLike;
  private rectPipeline: GpuPipelineLike;
  private inkPipeline: GpuPipelineLike;
  private reticlePipeline: GpuPipelineLike;
  private gridBindGroup: unknown;
  private reticleBindGroup: unknown;
  private rectStore: DynamicStorageBuffer;
  private inkStore: DynamicStorageBuffer;
  private compositePass: InkCompositePass;
  private imagePass: ImagePass;
  private slugPass: SlugPass;
  private surfaceConfig: SurfaceColorConfig;
  private overlayCanvas: HTMLCanvasElement | null = null;
  private overlayCtx: GpuCanvasContextLike | null = null;
  private overlayActive = false;
  private onSurfaceDirty: (() => void) | undefined;
  private stopWatchingDynamicRange: () => void;

  constructor(
    private canvas: HTMLCanvasElement,
    private ctx: GpuCanvasContextLike,
    private device: GpuDeviceLike,
    cfg: { surface: SurfaceColorConfig; options?: ImagePassOptions | undefined },
  ) {
    this.surfaceConfig = cfg.surface;
    const format = cfg.surface.format;
    this.uniformBuf = device.createBuffer({ size: 32, usage: USAGE_UNIFORM | USAGE_COPY_DST });
    this.reticleBuf = device.createBuffer({ size: 32, usage: USAGE_UNIFORM | USAGE_COPY_DST });
    this.gridPipeline = createPipeline(device, GRID_WGSL, format, "none");
    this.rectPipeline = createPipeline(device, RECT_WGSL, format, "straight");
    this.inkPipeline = createPipeline(device, INK_WGSL, format, "straight");
    this.reticlePipeline = createPipeline(device, RETICLE_WGSL, format, "straight");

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
    this.compositePass = new InkCompositePass(device, format, COMPOSITE_WGSL);
    this.imagePass = new ImagePass(device, format, this.uniformBuf, {
      ...cfg.options,
      canvas,
      hdrHeadroom: resolveDisplayHdrHeadroom(cfg.surface.toneMappingMode === "extended"),
    });
    this.slugPass = new SlugPass(device, format, this.uniformBuf);
    this.stopWatchingDynamicRange = watchDisplayDynamicRange((hdrActive) => {
      const next = reconfigureSurfaceToneMapping(this.ctx, this.device, this.surfaceConfig, hdrActive);
      if (next !== this.surfaceConfig) {
        this.surfaceConfig = next;
        if (this.overlayCtx) configureOverlaySurface(this.overlayCtx, this.device, next);
        this.imagePass.setHdrHeadroom(resolveDisplayHdrHeadroom(next.toneMappingMode === "extended"));
        this.onSurfaceDirty?.();
      }
    });
  }

  setOverlayCanvas(canvas: HTMLCanvasElement | null): void {
    if (this.overlayCanvas === canvas) return;
    this.overlayCanvas = canvas;
    this.overlayCtx = null;
    this.overlayActive = false;
    if (!canvas) return;
    const ctx = canvas.getContext("webgpu") as GpuCanvasContextLike | null;
    if (ctx && configureOverlaySurface(ctx, this.device, this.surfaceConfig)) {
      this.overlayCtx = ctx;
    }
  }

  get supportsHtmlInCanvas(): boolean {
    return this.imagePass.supportsHtmlInCanvas;
  }
  get isLinearSurface(): boolean {
    return this.surfaceConfig.isLinear;
  }
  get isHdrSurface(): boolean {
    return this.surfaceConfig.isLinear && this.surfaceConfig.toneMappingMode === "extended";
  }
  setWidgetSources(sources: ReadonlyMap<string, WidgetHtmlSource>): void {
    this.imagePass.setWidgetSources(sources);
  }
  uploadLiveFrame(frame: LiveAppFrameBitmap): void {
    this.imagePass.uploadLiveFrame(frame);
  }
  uploadLiveVideoFrame(frameId: string, videoFrame: VideoFrame, seq: number): void {
    this.imagePass.uploadLiveVideoFrame(frameId, videoFrame, seq);
  }
  evictLiveFrame(frameId: string): void {
    this.imagePass.evictLiveFrame(frameId);
  }
  retainLiveFrames(activeIds: ReadonlySet<string>): void {
    this.imagePass.retainLiveFrames(activeIds);
  }
  setMediaContext(ctx: MediaRenderContext): void {
    this.onSurfaceDirty = ctx.onAssetReady;
    this.imagePass.setMediaContext(ctx);
  }

  render(frame: FrameView): void {
    const pixelW = Math.max(1, Math.round(frame.viewportW * frame.dpr));
    const pixelH = Math.max(1, Math.round(frame.viewportH * frame.dpr));
    if (this.canvas.width !== pixelW || this.canvas.height !== pixelH) {
      this.canvas.width = pixelW;
      this.canvas.height = pixelH;
    }

    this.uploadFrameUniforms(frame);
    this.imagePass.prepare(frame);
    this.slugPass.prepare(frame);
    this.compositePass.prepare(frame, pixelW, pixelH);

    const mainView = this.ctx.getCurrentTexture().createView();
    const encoder = this.device.createCommandEncoder();
    const rawSplit = frame.overlayDrawOpStart ?? frame.drawOps.length;
    const split = this.overlayCtx
      ? Math.min(frame.drawOps.length, Math.max(0, rawSplit - (rawSplit % DRAW_OP_FLOATS)))
      : frame.drawOps.length;
    const hasOverlayOps = this.overlayCtx !== null && split < frame.drawOps.length;

    let pass = beginColorPass(encoder, mainView, "clear");
    pass.setPipeline(this.gridPipeline);
    pass.setBindGroup(0, this.gridBindGroup);
    pass.draw(3);

    const base = this.encodeDrawOps(encoder, {
      targetView: mainView,
      initialPass: pass,
      ops: frame.drawOps.subarray(0, split),
      initialCompIdx: 0,
    });
    pass = base.pass;
    if (!hasOverlayOps && frame.reticle) this.encodeReticle(pass);
    pass.end();

    this.encodeOverlayPass(encoder, frame, { pixelW, pixelH, split, hasOverlayOps, compIdx: base.compIdx });
    this.device.queue.submit([encoder.finish()]);
  }

  private encodeReticle(pass: GpuPassLike): void {
    pass.setPipeline(this.reticlePipeline);
    pass.setBindGroup(0, this.reticleBindGroup);
    pass.draw(6);
  }

  private encodeOverlayPass(
    encoder: GpuCommandEncoderLike,
    frame: FrameView,
    cfg: { pixelW: number; pixelH: number; split: number; hasOverlayOps: boolean; compIdx: number },
  ): void {
    if (!this.overlayCanvas || !this.overlayCtx) return;
    if (!cfg.hasOverlayOps && !this.overlayActive) return;
    if (this.overlayCanvas.width !== cfg.pixelW || this.overlayCanvas.height !== cfg.pixelH) {
      this.overlayCanvas.width = cfg.pixelW;
      this.overlayCanvas.height = cfg.pixelH;
    }
    const overlayView = this.overlayCtx.getCurrentTexture().createView();
    let pass = beginColorPass(encoder, overlayView, "clear");
    if (cfg.hasOverlayOps) {
      pass = this.encodeDrawOps(encoder, {
        targetView: overlayView,
        initialPass: pass,
        ops: frame.drawOps.subarray(cfg.split),
        initialCompIdx: cfg.compIdx,
      }).pass;
      if (frame.reticle) this.encodeReticle(pass);
      this.overlayActive = true;
    } else {
      this.overlayActive = false;
    }
    pass.end();
  }

  dispose(): void {
    this.stopWatchingDynamicRange();
    this.uniformBuf.destroy();
    this.reticleBuf.destroy();
    this.rectStore.destroy();
    this.inkStore.destroy();
    this.compositePass.dispose();
    this.imagePass.dispose();
    this.slugPass.dispose();
    this.device.destroy();
  }

  private uploadFrameUniforms(frame: FrameView): void {
    writeFrameUniforms(
      this.device,
      {
        uniformBuf: this.uniformBuf,
        reticleBuf: this.reticleBuf,
        uniformScratch: this.uniformScratch,
        reticleScratch: this.reticleScratch,
      },
      frame,
      this.surfaceConfig.isLinear,
    );
    this.rectStore.upload(frame.rects);
    this.inkStore.upload(frame.inkSegments);
  }

  private encodeDrawOps(
    encoder: GpuCommandEncoderLike,
    args: { targetView: unknown; initialPass: GpuPassLike; ops: Float32Array; initialCompIdx: number },
  ): { pass: GpuPassLike; compIdx: number } {
    let pass = args.initialPass;
    let compIdx = args.initialCompIdx;
    for (let i = 0; i + DRAW_OP_FLOATS <= args.ops.length; i += DRAW_OP_FLOATS) {
      const op = decodeDrawOp(args.ops, i);
      if (op.count <= 0) continue;
      if (op.kind === DRAW_OP_RECT) {
        pass.setPipeline(this.rectPipeline);
        pass.setBindGroup(0, this.rectStore.bindGroup);
        pass.draw(6, op.count, 0, op.start);
      } else if (op.kind === DRAW_OP_INK) {
        pass = this.encodeInkOp(encoder, args.targetView, pass, { ...op, compIdx });
        if (op.opacity < 0.999) compIdx++;
      } else if (op.kind === DRAW_OP_IMAGE) {
        this.imagePass.encode(pass, op.start, op.count);
      } else if (op.kind === DRAW_OP_GLYPH) {
        this.slugPass.encode(pass, op.start, op.count);
      }
    }
    return { pass, compIdx };
  }

  private encodeInkOp(
    encoder: GpuCommandEncoderLike,
    mainView: unknown,
    pass: GpuPassLike,
    op: { start: number; count: number; opacity: number; compIdx: number },
  ): GpuPassLike {
    if (op.opacity < 0.999) {
      return this.compositePass.encodeIsolated(encoder, mainView, pass, {
        pipeline: this.inkPipeline,
        bindGroup: this.inkStore.bindGroup,
        ...op,
      });
    }
    pass.setPipeline(this.inkPipeline);
    pass.setBindGroup(0, this.inkStore.bindGroup);
    pass.draw(6, op.count, 0, op.start);
    return pass;
  }
}

/** Initialize the required WebGPU renderer, throwing a clear error if WebGPU is unavailable. */
export async function createWebGpuRenderer(
  canvas: HTMLCanvasElement,
  options?: ImagePassOptions,
): Promise<SurfaceRenderer> {
  const init = await requestWebGpuSurface(canvas);
  if (!init) {
    throw new Error("WebGPU is required to render this canvas. Please use a WebGPU-enabled browser.");
  }
  return new WebGpuSurfaceRenderer(canvas, init.ctx, init.device, { surface: init.surface, options });
}
