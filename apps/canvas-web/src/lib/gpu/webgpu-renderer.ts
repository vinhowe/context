import { type BackdropLiveProbe, notifyBackdropSubscribers } from "./backdrop-luminance";
import { GpuPassProfiler } from "./gpu-pass-profiler";
import { ImagePass, type ImagePassOptions } from "./image-pass";
import { TranslucentStrokeAtlas } from "./ink-atlas";
import {
  type CorePipelines,
  createCorePipelines,
  createGpuExecTracker,
  encodeFrameDrawOps,
  formatSlowRenderPhase,
} from "./ink-batch";
import type { DrawableActivityTier } from "./live-drawable-scheduler";
import type { LiveDrawableUvRect } from "./live-drawable-slice";
import { LiveTextureLumaProbe } from "./live-luma-probe";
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
import { disposeRendererPasses, rebindRendererTargetFormat } from "./webgpu-pipelines";
import {
  attachGpuErrorTelemetry,
  buildRendererDiagnostics,
  computeCanvasBackingSize,
  configureOverlaySurface,
  type GpuErrorTracker,
  reconfigureSurfaceToneMapping,
  requestWebGpuSurface,
  resolveDisplayHdrHeadroom,
  type SurfaceColorConfig,
  switchSurfaceHdrMode,
  syncCanvasPixelSize,
  watchDisplayDynamicRange,
} from "./webgpu-surface";
import type { GpuCanvasContextLike, GpuCommandEncoderLike, GpuDeviceLike, GpuPassLike } from "./webgpu-types";

const CORE_SHADERS = { grid: GRID_WGSL, rect: RECT_WGSL, ink: INK_WGSL, reticle: RETICLE_WGSL };
const HDR_DEMOTE_HYSTERESIS_MS = 1500;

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
  private liveLumaProbe: LiveTextureLumaProbe;
  private liveProbeAdapter: BackdropLiveProbe;
  private lastHdrVisibleAtMs = 0;
  private onSurfaceDirty: (() => void) | undefined;
  private onDeviceLost: ((reason: string) => void) | null = null;
  private deviceLost = false;
  private stopWatchingDynamicRange: () => void;

  constructor(
    private canvas: HTMLCanvasElement,
    private ctx: GpuCanvasContextLike,
    private device: GpuDeviceLike,
    cfg: { surface: SurfaceColorConfig; options?: ImagePassOptions | undefined },
  ) {
    this.surfaceConfig = cfg.surface;
    this.gpuErrors = attachGpuErrorTelemetry(device, (reason) => {
      this.deviceLost = true;
      console.error(`[canvas-web] WebGPU device lost: ${reason} | ${JSON.stringify(this.diagnostics())}`);
      this.onDeviceLost?.(reason);
    });
    this.gpuExecTracker = createGpuExecTracker(device);
    this.passProfiler = new GpuPassProfiler(device);
    this.liveLumaProbe = new LiveTextureLumaProbe(device);
    this.liveProbeAdapter = {
      getSlot: (texId) => this.imagePass.getLiveTextureSlot(texId),
      dispatch: (slot, pts, onResult) => this.liveLumaProbe.probe(slot, pts, onResult),
    };
    const format = cfg.surface.format;
    this.core = createCorePipelines(device, format, CORE_SHADERS);
    const uniformBuf = this.core.uniforms.uniformBuf;
    this.rectStore = new DynamicStorageBuffer(device, this.core.rectPipeline, uniformBuf);
    this.inkStore = new DynamicStorageBuffer(device, this.core.inkPipeline, uniformBuf);
    this.strokeAtlas = new TranslucentStrokeAtlas(device, format, uniformBuf);
    this.compositePass = new InkCompositePass(device, format, COMPOSITE_WGSL);
    this.imagePass = new ImagePass(device, format, uniformBuf, {
      ...cfg.options,
      canvas,
      hdrCapable: cfg.surface.hdrCapable,
      hdrHeadroom: resolveDisplayHdrHeadroom(cfg.surface.hdrDisplayActive),
    });
    this.slugPass = new SlugPass(device, format, uniformBuf);
    this.stopWatchingDynamicRange = watchDisplayDynamicRange((hdrActive) => {
      const next = reconfigureSurfaceToneMapping(this.ctx, this.device, this.surfaceConfig, hdrActive);
      if (next !== this.surfaceConfig) {
        this.surfaceConfig = next;
        if (this.overlayCtx) configureOverlaySurface(this.overlayCtx, this.device, next);
        this.imagePass.setHdrHeadroom(resolveDisplayHdrHeadroom(next.hdrDisplayActive));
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
  registerLiveWidgetElement = (nodeId: string, element: HTMLElement, opts?: { waitForReady?: boolean }): void =>
    this.imagePass.registerLiveWidgetElement(nodeId, element, opts);
  setLiveWidgetReady = (nodeId: string, ready: boolean): void => this.imagePass.setLiveWidgetReady(nodeId, ready);
  unregisterLiveWidgetElement = (nodeId: string, element: HTMLElement): void =>
    this.imagePass.unregisterLiveWidgetElement(nodeId, element);
  setLiveWidgetSlice = (nodeId: string, uvRect: LiveDrawableUvRect): void =>
    this.imagePass.setLiveWidgetSlice(nodeId, uvRect);
  notifyLiveWidgetRepaint = (nodeId: string): void => this.imagePass.notifyLiveWidgetRepaint(nodeId);
  setLiveWidgetsYielded = (yielded: boolean): void => this.imagePass.setLiveWidgetsYielded(yielded);
  setLiveWidgetTier = (nodeId: string, tier: DrawableActivityTier): void =>
    this.imagePass.setLiveWidgetTier(nodeId, tier);
  captureLiveWidgetSnapshot = (nodeId: string): Promise<string | null> | null =>
    this.imagePass.captureLiveWidgetSnapshot(nodeId);
  uploadLiveVideoFrame = (id: string, vf: VideoFrame, seq: number, uvRect?: LiveDrawableUvRect): void =>
    this.imagePass.uploadLiveVideoFrame(id, vf, seq, uvRect);
  evictLiveFrame = (id: string): void => this.imagePass.evictLiveFrame(id);
  retainLiveFrames = (activeIds: ReadonlySet<string>): void => this.imagePass.retainLiveFrames(activeIds);
  lastSlowRenderPhase = (): string | null => this.lastSlowPhase;
  lastGpuPassBreakdown = (): string | null => this.passProfiler.lastBreakdown();
  setGpuExecCallback = (cb: ((execMs: number) => void) | null): void => this.gpuExecTracker.setCallback(cb);
  setOnDeviceLost(cb: ((reason: string) => void) | null): void {
    this.onDeviceLost = cb;
  }

  setMediaContext(ctx: MediaRenderContext): void {
    this.onSurfaceDirty = ctx.onAssetReady;
    this.imagePass.setMediaContext(ctx);
  }

  private passBundle() {
    return {
      core: this.core,
      rectStore: this.rectStore,
      inkStore: this.inkStore,
      strokeAtlas: this.strokeAtlas,
      compositePass: this.compositePass,
      slugPass: this.slugPass,
      imagePass: this.imagePass,
      passProfiler: this.passProfiler,
    };
  }

  private syncHdrPromotion(frame: FrameView, nowMs: number): void {
    const visible = this.imagePass.hasVisibleHdr;
    if (visible) this.lastHdrVisibleAtMs = nowMs;
    const keepHdr = this.surfaceConfig.isLinear && nowMs - this.lastHdrVisibleAtMs < HDR_DEMOTE_HYSTERESIS_MS;
    const wantHdr = this.surfaceConfig.hdrCapable && this.surfaceConfig.hdrDisplayActive && (visible || keepHdr);
    if (wantHdr === this.surfaceConfig.isLinear) return;
    const next = switchSurfaceHdrMode(this.ctx, this.device, this.surfaceConfig, wantHdr);
    if (next === this.surfaceConfig) return;
    const formatChanged = next.format !== this.surfaceConfig.format;
    this.surfaceConfig = next;
    if (!formatChanged) return;
    rebindRendererTargetFormat(this.device, next.format, CORE_SHADERS, this.passBundle());
    if (this.overlayCtx) configureOverlaySurface(this.overlayCtx, this.device, next);
    this.imagePass.prepare(frame);
  }

  private preparePasses(frame: FrameView, pixelW: number, pixelH: number, t0: number) {
    this.imagePass.prepare(frame);
    this.syncHdrPromotion(frame, t0);
    const tImg = performance.now();
    writeFrameUniforms(this.device, this.core.uniforms, frame, this.surfaceConfig.surfaceMode);
    this.rectStore.upload(frame.rects);
    this.inkStore.upload(frame.inkSegments);
    const tUp = performance.now();
    this.slugPass.prepare(frame);
    const tSlug = performance.now();
    this.strokeAtlas.prepare(frame, this.inkStore.buffer);
    if (this.strokeAtlas.hasOverflow) this.compositePass.prepare(frame, pixelW, pixelH);
    const tComp = performance.now();
    return { uploadMs: tUp - tImg, imageMs: tImg - t0, slugMs: tSlug - tUp, compMs: tComp - tSlug, tComp };
  }

  private resolveOverlaySplit(frame: FrameView): { split: number; hasOverlayOps: boolean } {
    const rawSplit = frame.overlayDrawOpStart ?? frame.drawOps.length;
    const split = this.overlayCtx
      ? Math.min(frame.drawOps.length, Math.max(0, rawSplit - (rawSplit % DRAW_OP_FLOATS)))
      : frame.drawOps.length;
    return { split, hasOverlayOps: this.overlayCtx !== null && split < frame.drawOps.length };
  }

  render(frame: FrameView): void {
    if (this.deviceLost) return;
    const t0 = performance.now();
    this.passProfiler.beginFrame(t0);
    const { pixelW, pixelH, effectiveDpr } = computeCanvasBackingSize(frame.viewportW, frame.viewportH, frame.dpr);
    syncCanvasPixelSize(this.canvas, pixelW, pixelH);
    const effectiveFrame = effectiveDpr === frame.dpr ? frame : { ...frame, dpr: effectiveDpr };

    const prep = this.preparePasses(effectiveFrame, pixelW, pixelH, t0);
    const mainView = this.ctx.getCurrentTexture().createView();
    const tAcq = performance.now();
    const encoder = this.device.createCommandEncoder();
    const { split, hasOverlayOps } = this.resolveOverlaySplit(frame);
    this.lastOverlaySplit = split;
    this.lastDrawOpCount = frame.drawOps.length;

    const splitDiag = this.passProfiler.splitSubsystemsThisFrame;
    const initLabel = splitDiag ? "grid" : "main";
    this.strokeAtlas.encodePrePass(encoder, (label) => this.passProfiler.passWrites(label));
    const initPass = beginColorPass(encoder, mainView, "clear", {
      timestampWrites: this.passProfiler.passWrites(initLabel),
    });
    initPass.setPipeline(this.core.gridPipeline);
    initPass.setBindGroup(0, this.core.gridBindGroup);
    initPass.draw(3);
    const base = this.encodeDrawOps(encoder, {
      targetView: mainView,
      initialPass: initPass,
      ops: frame.drawOps.subarray(0, split),
      initialCompIdx: 0,
      splitLabel: splitDiag ? initLabel : null,
    });
    if (!hasOverlayOps && frame.reticle) this.encodeReticle(base.pass);
    base.pass.end();
    this.encodeOverlayPass(encoder, frame, { pixelW, pixelH, split, hasOverlayOps, compIdx: base.compIdx });
    const hasQueries = this.passProfiler.resolveAndCopy(encoder);
    const cmdBuf = encoder.finish();
    const tEnc = performance.now();
    this.device.queue.submit([cmdBuf]);
    const tSub = performance.now();
    this.gpuExecTracker.trackSubmit(tSub);
    if (hasQueries) this.passProfiler.scheduleReadback();
    notifyBackdropSubscribers(
      this.canvas.parentElement,
      effectiveFrame,
      (id, u, v) => this.imagePass.sampleLumaAt(id, u, v),
      this.liveLumaProbe.isAvailable ? this.liveProbeAdapter : undefined,
    );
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
        liveHtmlInCanvasCount: this.imagePass.liveHtmlInCanvasCount,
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
    if (!this.overlayCanvas || !this.overlayCtx || (!cfg.hasOverlayOps && !this.overlayActive)) return;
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
    }
    this.overlayActive = cfg.hasOverlayOps;
    pass.end();
  }

  dispose(): void {
    this.deviceLost = true;
    this.onDeviceLost = null;
    this.stopWatchingDynamicRange();
    this.liveLumaProbe.dispose();
    disposeRendererPasses(this.device, this.passBundle());
  }

  private encodeDrawOps(
    encoder: GpuCommandEncoderLike,
    args: Parameters<typeof encodeFrameDrawOps>[1],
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
