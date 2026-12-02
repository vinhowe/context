import type { LiveAppFrameBitmap } from "../live-frames";
import { GpuPassProfiler } from "./gpu-pass-profiler";
import type { WidgetHtmlSource } from "./html-in-canvas";
import { ImagePass, type ImagePassOptions } from "./image-pass";
import { TranslucentStrokeAtlas } from "./ink-atlas";
import {
  type CorePipelines,
  createCorePipelines,
  createGpuExecTracker,
  encodeFrameDrawOps,
  formatSlowRenderPhase,
} from "./ink-batch";
import { COMPOSITE_WGSL, RETICLE_WGSL } from "./reticle-shader";
import { GRID_WGSL, INK_WGSL, RECT_WGSL } from "./shaders";
import { SlugPass } from "./slug-pass";
import {
  DRAW_OP_FLOATS,
  type FrameView,
  type MediaRenderContext,
  type RendererDiagnostics,
  type SurfaceRenderer,
} from "./types";
import { beginColorPass, DynamicStorageBuffer, InkCompositePass, writeFrameUniforms } from "./webgpu-helpers";
import {
  attachGpuErrorTelemetry,
  buildRendererDiagnostics,
  configureOverlaySurface,
  type GpuErrorTracker,
  reconfigureSurfaceToneMapping,
  requestWebGpuSurface,
  resolveDisplayHdrHeadroom,
  type SurfaceColorConfig,
  syncCanvasPixelSize,
  watchDisplayDynamicRange,
} from "./webgpu-surface";
import type { GpuCanvasContextLike, GpuCommandEncoderLike, GpuDeviceLike, GpuPassLike } from "./webgpu-types";

class WebGpuSurfaceRenderer implements SurfaceRenderer {
  readonly backend = "webgpu" as const;
  private core: CorePipelines;
  private rectStore: DynamicStorageBuffer;
  private inkStore: DynamicStorageBuffer;
  private strokeAtlas: TranslucentStrokeAtlas;
  private compositePass: InkCompositePass;
  private imagePass: ImagePass;
  private slugPass: SlugPass;
  private surfaceConfig: SurfaceColorConfig;
  private gpuErrors: GpuErrorTracker;
  private overlayCanvas: HTMLCanvasElement | null = null;
  private overlayCtx: GpuCanvasContextLike | null = null;
  private overlayActive = false;
  private lastOverlaySplit = 0;
  private lastDrawOpCount = 0;
  private lastSlowPhase: string | null = null;
  private gpuExecTracker: ReturnType<typeof createGpuExecTracker>;
  private passProfiler: GpuPassProfiler;
  private onSurfaceDirty: (() => void) | undefined;
  private stopWatchingDynamicRange: () => void;

  constructor(
    private canvas: HTMLCanvasElement,
    private ctx: GpuCanvasContextLike,
    private device: GpuDeviceLike,
    cfg: { surface: SurfaceColorConfig; options?: ImagePassOptions | undefined },
  ) {
    this.surfaceConfig = cfg.surface;
    this.gpuErrors = attachGpuErrorTelemetry(device);
    this.gpuExecTracker = createGpuExecTracker(device);
    this.passProfiler = new GpuPassProfiler(device);
    const format = cfg.surface.format;
    this.core = createCorePipelines(device, format, {
      grid: GRID_WGSL,
      rect: RECT_WGSL,
      ink: INK_WGSL,
      reticle: RETICLE_WGSL,
    });
    const uniformBuf = this.core.uniforms.uniformBuf;
    this.rectStore = new DynamicStorageBuffer(device, this.core.rectPipeline, uniformBuf);
    this.inkStore = new DynamicStorageBuffer(device, this.core.inkPipeline, uniformBuf);
    this.strokeAtlas = new TranslucentStrokeAtlas(device, format, uniformBuf);
    this.compositePass = new InkCompositePass(device, format, COMPOSITE_WGSL);
    this.imagePass = new ImagePass(device, format, uniformBuf, {
      ...cfg.options,
      canvas,
      hdrHeadroom: resolveDisplayHdrHeadroom(cfg.surface.toneMappingMode === "extended"),
    });
    this.slugPass = new SlugPass(device, format, uniformBuf);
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

  lastSlowRenderPhase(): string | null {
    return this.lastSlowPhase;
  }
  lastGpuPassBreakdown(): string | null {
    return this.passProfiler.lastBreakdown();
  }
  setGpuExecCallback(cb: ((execMs: number) => void) | null): void {
    this.gpuExecTracker.setCallback(cb);
  }

  private preparePasses(frame: FrameView, pixelW: number, pixelH: number, t0: number) {
    writeFrameUniforms(this.device, this.core.uniforms, frame, this.surfaceConfig.isLinear);
    this.rectStore.upload(frame.rects);
    this.inkStore.upload(frame.inkSegments);
    const tUp = performance.now();
    this.imagePass.prepare(frame);
    const tImg = performance.now();
    this.slugPass.prepare(frame);
    const tSlug = performance.now();
    this.strokeAtlas.prepare(frame, this.inkStore.buffer);
    if (this.strokeAtlas.hasOverflow) this.compositePass.prepare(frame, pixelW, pixelH);
    const tComp = performance.now();
    return { uploadMs: tUp - t0, imageMs: tImg - tUp, slugMs: tSlug - tImg, compMs: tComp - tSlug, tComp };
  }

  render(frame: FrameView): void {
    const t0 = performance.now();
    this.passProfiler.beginFrame(t0);
    const pixelW = Math.max(1, Math.round(frame.viewportW * frame.dpr));
    const pixelH = Math.max(1, Math.round(frame.viewportH * frame.dpr));
    syncCanvasPixelSize(this.canvas, pixelW, pixelH);

    const prep = this.preparePasses(frame, pixelW, pixelH, t0);
    const mainView = this.ctx.getCurrentTexture().createView();
    const tAcq = performance.now();
    const encoder = this.device.createCommandEncoder();
    const rawSplit = frame.overlayDrawOpStart ?? frame.drawOps.length;
    const split = this.overlayCtx
      ? Math.min(frame.drawOps.length, Math.max(0, rawSplit - (rawSplit % DRAW_OP_FLOATS)))
      : frame.drawOps.length;
    const hasOverlayOps = this.overlayCtx !== null && split < frame.drawOps.length;
    this.lastOverlaySplit = split;
    this.lastDrawOpCount = frame.drawOps.length;

    const splitDiag = this.passProfiler.splitSubsystemsThisFrame;
    const initLabel = splitDiag ? "grid" : "main";
    this.strokeAtlas.encodePrePass(encoder, (label) => this.passProfiler.passWrites(label));
    let pass = beginColorPass(encoder, mainView, "clear", { timestampWrites: this.passProfiler.passWrites(initLabel) });
    pass.setPipeline(this.core.gridPipeline);
    pass.setBindGroup(0, this.core.gridBindGroup);
    pass.draw(3);

    const base = this.encodeDrawOps(encoder, {
      targetView: mainView,
      initialPass: pass,
      ops: frame.drawOps.subarray(0, split),
      initialCompIdx: 0,
      splitLabel: splitDiag ? initLabel : null,
    });
    pass = base.pass;
    if (!hasOverlayOps && frame.reticle) this.encodeReticle(pass);
    pass.end();

    this.encodeOverlayPass(encoder, frame, { pixelW, pixelH, split, hasOverlayOps, compIdx: base.compIdx });
    const hasQueries = this.passProfiler.resolveAndCopy(encoder);
    const cmdBuf = encoder.finish();
    const tEnc = performance.now();
    this.device.queue.submit([cmdBuf]);
    const tSub = performance.now();
    this.gpuExecTracker.trackSubmit(tSub);
    if (hasQueries) this.passProfiler.scheduleReadback();
    this.lastSlowPhase = formatSlowRenderPhase({
      ...prep,
      acquireMs: tAcq - prep.tComp,
      encodeMs: tEnc - tAcq,
      submitMs: tSub - tEnc,
      totalMs: tSub - t0,
    });
  }

  diagnostics(): RendererDiagnostics {
    return {
      ...buildRendererDiagnostics(this.surfaceConfig, this.gpuErrors, {
        supportsHtmlInCanvas: this.imagePass.supportsHtmlInCanvas,
        overlayConfigured: this.overlayCtx !== null,
        overlayActive: this.overlayActive,
        lastOverlaySplit: this.lastOverlaySplit,
        lastDrawOpCount: this.lastDrawOpCount,
        liveFrames: this.imagePass.liveFrameStats(),
      }),
      gpuPassBreakdown: this.passProfiler.lastBreakdown(),
    };
  }

  private encodeReticle(pass: GpuPassLike): void {
    pass.setPipeline(this.core.reticlePipeline);
    pass.setBindGroup(0, this.core.reticleBindGroup);
    pass.draw(6);
  }

  private encodeOverlayPass(
    encoder: GpuCommandEncoderLike,
    frame: FrameView,
    cfg: { pixelW: number; pixelH: number; split: number; hasOverlayOps: boolean; compIdx: number },
  ): void {
    if (!this.overlayCanvas || !this.overlayCtx) return;
    if (!cfg.hasOverlayOps && !this.overlayActive) return;
    syncCanvasPixelSize(this.overlayCanvas, cfg.pixelW, cfg.pixelH);
    const overlayView = this.overlayCtx.getCurrentTexture().createView();
    let pass = beginColorPass(encoder, overlayView, "clear", {
      transparent: true,
      timestampWrites: this.passProfiler.passWrites("overlay"),
    });
    if (cfg.hasOverlayOps) {
      pass = this.encodeDrawOps(encoder, {
        targetView: overlayView,
        initialPass: pass,
        ops: frame.drawOps.subarray(cfg.split),
        initialCompIdx: cfg.compIdx,
        splitLabel: null,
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
    this.core.uniforms.uniformBuf.destroy();
    this.core.uniforms.reticleBuf.destroy();
    this.rectStore.destroy();
    this.inkStore.destroy();
    this.strokeAtlas.dispose();
    this.compositePass.dispose();
    this.imagePass.dispose();
    this.slugPass.dispose();
    this.passProfiler.dispose();
    this.device.destroy();
  }

  private encodeDrawOps(
    encoder: GpuCommandEncoderLike,
    args: {
      targetView: unknown;
      initialPass: GpuPassLike;
      ops: Float32Array;
      initialCompIdx: number;
      splitLabel: string | null;
    },
  ): { pass: GpuPassLike; compIdx: number } {
    return encodeFrameDrawOps(encoder, args, {
      rectPipeline: this.core.rectPipeline,
      rectBindGroup: this.rectStore.bindGroup,
      inkPipeline: this.core.inkPipeline,
      inkBindGroup: this.inkStore.bindGroup,
      compositePass: this.compositePass,
      strokeAtlas: this.strokeAtlas,
      encodeImage: (p, s, c) => this.imagePass.encode(p, s, c),
      encodeGlyph: (p, s, c) => this.slugPass.encode(p, s, c),
      passWrites: (label) => this.passProfiler.passWrites(label),
    });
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
