import { registerCanvasGpuMemoryReader } from "#lib/host-config";
import { type BackdropLiveProbe, notifyBackdropSubscribers } from "./backdrop-luminance";
import { GpuPassProfiler } from "./gpu-pass-profiler";
import { ImagePass, type ImagePassOptions } from "./image-pass";
import { TranslucentStrokeAtlas } from "./ink-atlas";
import {
  type CorePipelines,
  createCorePipelines,
  createGpuExecTracker,
  type DrawOpsEncodeTargets,
  encodeFrameDrawOps,
  formatSlowRenderPhase,
} from "./ink-batch";
import type { DrawableActivityTier } from "./live-drawable-scheduler";
import type { LiveDrawableUvRect } from "./live-drawable-slice";
import { LiveTextureLumaProbe } from "./live-luma-probe";
import { COMPOSITE_WGSL, GRID_WGSL, INK_WGSL, RECT_WGSL, RETICLE_WGSL } from "./shaders.ts";
import { SlugPass } from "./slug-pass";
import { TileAtlasPool, tileBakeAsFrameView } from "./tile-atlas";
import {
  DRAW_OP_FLOATS,
  type FrameView,
  type MediaRenderContext,
  type RendererDiagnostics,
  type SurfaceRenderer,
  type TileBakeFrameView,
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
  resolveNextHdrMode,
  type SurfaceColorConfig,
  switchSurfaceHdrMode,
  syncCanvasPixelSize,
  watchDisplayDynamicRange,
} from "./webgpu-surface";
import type { GpuCanvasContextLike, GpuCommandEncoderLike, GpuDeviceLike, GpuPassLike } from "./webgpu-types";

const CORE_SHADERS = { grid: GRID_WGSL, rect: RECT_WGSL, ink: INK_WGSL, reticle: RETICLE_WGSL };
const HDR_DEMOTE_HYSTERESIS_MS = 1500;
const activeRenderers = new Set<WebGpuSurfaceRenderer>();

function readActiveGpuMemory(): { gpuEstimateBytes: number; activeRenderers: number } {
  let gpuEstimateBytes = 0;
  for (const r of activeRenderers) gpuEstimateBytes += r.estimatedGpuBytes();
  return { gpuEstimateBytes, activeRenderers: activeRenderers.size };
}

class WebGpuSurfaceRenderer implements SurfaceRenderer {
  readonly backend = "webgpu" as const;
  private core: CorePipelines;
  private rectStore: DynamicStorageBuffer;
  private inkStore: DynamicStorageBuffer;
  private strokeAtlas: TranslucentStrokeAtlas;
  private compositePass: InkCompositePass;
  private imagePass: ImagePass;
  private slugPass: SlugPass;
  private tileAtlas: TileAtlasPool;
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
  private readonly passWritesFn: (label: string) => ReturnType<GpuPassProfiler["passWrites"]>;
  private readonly sampleLumaFn: (id: number, u: number, v: number) => number | null;
  private readonly drawTargets: DrawOpsEncodeTargets;
  private readonly submitBatch: [unknown] = [null];
  private readonly phaseTimings = {
    uploadMs: 0,
    imageMs: 0,
    slugMs: 0,
    compMs: 0,
    acquireMs: 0,
    encodeMs: 0,
    submitMs: 0,
    totalMs: 0,
  };
  private lastHdrVisibleAtMs = 0;
  private pendingHdrPromote = false;
  private onSurfaceDirty: (() => void) | undefined;
  private onDeviceLost: ((reason: string) => void) | null = null;
  private onTilePoolInvalidated: (() => void) | null = null;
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
    this.tileAtlas = new TileAtlasPool(device, format, uniformBuf);
    this.passWritesFn = (label) => this.passProfiler.passWrites(label);
    this.sampleLumaFn = (id, u, v) => this.imagePass.sampleLumaAt(id, u, v);
    this.drawTargets = {
      rectPipeline: this.core.rectPipeline,
      rectBindGroup: this.rectStore.bindGroup,
      inkPipeline: this.core.inkPipeline,
      inkBindGroup: this.inkStore.bindGroup,
      compositePass: this.compositePass,
      strokeAtlas: this.strokeAtlas,
      encodeImage: (p, s, c) => this.imagePass.encode(p, s, c),
      encodeGlyph: (p, s, c) => this.slugPass.encode(p, s, c),
      passWrites: this.passWritesFn,
    };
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
  setOnTilePoolInvalidated(cb: (() => void) | null): void {
    this.onTilePoolInvalidated = cb;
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
      tileAtlas: this.tileAtlas,
      passProfiler: this.passProfiler,
    };
  }

  private syncHdrPromotion(frame: FrameView, nowMs: number): void {
    const plan = resolveNextHdrMode({
      surface: this.surfaceConfig,
      hasVisibleHdr: this.imagePass.hasVisibleHdr || this.tileAtlas.hasVisibleHdr(frame.tileCompositeQuads),
      pendingPromote: this.pendingHdrPromote,
      hasAnyHdrTiles: this.tileAtlas.hasAnyHdr,
      hasTiledQuads: Boolean(frame.tileCompositeQuads?.length),
      nowMs,
      lastHdrVisibleAtMs: this.lastHdrVisibleAtMs,
      demoteHysteresisMs: HDR_DEMOTE_HYSTERESIS_MS,
    });
    this.lastHdrVisibleAtMs = plan.lastHdrVisibleAtMs;
    if (plan.clearPendingPromote) this.pendingHdrPromote = false;
    if (plan.action === "none") return;
    if (plan.action === "defer_tiled") {
      this.onTilePoolInvalidated?.();
      this.onSurfaceDirty?.();
      return;
    }
    const next = switchSurfaceHdrMode(this.ctx, this.device, this.surfaceConfig, plan.wantHdr);
    if (next === this.surfaceConfig) return;
    const formatChanged = next.format !== this.surfaceConfig.format;
    this.surfaceConfig = next;
    if (formatChanged) this.rebindAfterFormatChange(frame, next);
  }

  private rebindAfterFormatChange(frame: FrameView, next: SurfaceColorConfig): void {
    rebindRendererTargetFormat(this.device, next.format, CORE_SHADERS, this.passBundle());
    this.onTilePoolInvalidated?.();
    this.onSurfaceDirty?.();
    if (this.overlayCtx) configureOverlaySurface(this.overlayCtx, this.device, next);
    this.imagePass.prepare(frame);
  }

  private preparePasses(
    frame: FrameView,
    size: { pixelW: number; pixelH: number },
    t0: number,
    isTileBake = false,
  ): number {
    this.imagePass.prepare(frame, isTileBake);
    if (!isTileBake) this.syncHdrPromotion(frame, t0);
    const tImg = performance.now();
    writeFrameUniforms(this.device, this.core.uniforms, frame, this.surfaceConfig.surfaceMode);
    this.rectStore.upload(frame.rects, frame.staticRectFloats ?? 0, frame.staticEpoch);
    this.inkStore.upload(frame.inkSegments, frame.staticInkFloats ?? 0, frame.staticEpoch);
    const tUp = performance.now();
    this.slugPass.prepare(frame);
    const tSlug = performance.now();
    this.strokeAtlas.prepare(frame, this.inkStore.buffer);
    if (this.strokeAtlas.hasOverflow) this.compositePass.prepare(frame, size.pixelW, size.pixelH);
    if (!isTileBake) this.tileAtlas.prepare(frame.tileCompositeQuads);
    const tComp = performance.now();
    if (!isTileBake) {
      this.phaseTimings.imageMs = tImg - t0;
      this.phaseTimings.uploadMs = tUp - tImg;
      this.phaseTimings.slugMs = tSlug - tUp;
      this.phaseTimings.compMs = tComp - tSlug;
    }
    return tComp;
  }

  private bakeTileLayers(bakes: readonly TileBakeFrameView[], t0: number): void {
    for (const bake of bakes) {
      if (bake.tileCompositeQuads?.length) {
        const hasHdr = this.tileAtlas.bakeDownsample(bake, this.core.uniforms, this.surfaceConfig.surfaceMode);
        if (hasHdr && !this.surfaceConfig.isLinear) this.pendingHdrPromote = true;
        continue;
      }
      const bakeFrame = tileBakeAsFrameView(bake);
      this.preparePasses(bakeFrame, { pixelW: bake.tilePx, pixelH: bake.tilePx }, t0, true);
      const tileView = this.tileAtlas.layerView(bake.layer);
      const hasHdr = this.imagePass.hasVisibleHdr;
      this.tileAtlas.setLayerHasHdr(bake.layer, hasHdr);
      if (hasHdr && !this.surfaceConfig.isLinear) this.pendingHdrPromote = true;
      const encoder = this.device.createCommandEncoder();
      this.strokeAtlas.encodePrePass(encoder, this.passWritesFn);
      const initPass = beginColorPass(encoder, tileView, "clear", true);
      const base = this.encodeDrawOps(encoder, {
        targetView: tileView,
        initialPass: initPass,
        ops: bakeFrame.drawOps,
        initialCompIdx: 0,
        splitLabel: null,
      });
      base.pass.end();
      this.submitBatch[0] = encoder.finish();
      this.device.queue.submit(this.submitBatch);
      this.submitBatch[0] = null;
    }
  }

  private resolveOverlaySplit(frame: FrameView): number {
    if (!this.overlayCtx) return frame.drawOps.length;
    const rawSplit = frame.overlayDrawOpStart ?? frame.drawOps.length;
    return Math.min(frame.drawOps.length, Math.max(0, rawSplit - (rawSplit % DRAW_OP_FLOATS)));
  }

  private shouldEncodeOverlay(hasOverlayOps: boolean): boolean {
    return this.overlayCanvas !== null && this.overlayCtx !== null && (hasOverlayOps || this.overlayActive);
  }

  private encodeScenePasses(
    encoder: GpuCommandEncoderLike,
    mainView: unknown,
    frame: FrameView,
    size: { pixelW: number; pixelH: number },
  ): void {
    const split = this.resolveOverlaySplit(frame);
    const hasOverlayOps = this.overlayCtx !== null && split < frame.drawOps.length;
    this.lastOverlaySplit = split;
    this.lastDrawOpCount = frame.drawOps.length;

    const splitDiag = this.passProfiler.splitSubsystemsThisFrame;
    const initLabel = splitDiag ? "grid" : "main";
    this.strokeAtlas.encodePrePass(encoder, this.passWritesFn);
    const initTs = this.passProfiler.passWrites(initLabel);
    const initPass = beginColorPass(encoder, mainView, "clear", initTs ? { timestampWrites: initTs } : false);
    initPass.setPipeline(this.core.gridPipeline);
    initPass.setBindGroup(0, this.core.gridBindGroup);
    initPass.draw(3);
    this.tileAtlas.encodeComposite(initPass);
    const base = this.encodeDrawOps(encoder, {
      targetView: mainView,
      initialPass: initPass,
      ops: split === frame.drawOps.length ? frame.drawOps : frame.drawOps.subarray(0, split),
      initialCompIdx: 0,
      splitLabel: splitDiag ? initLabel : null,
    });
    if (!hasOverlayOps && frame.reticle) this.encodeReticle(base.pass);
    base.pass.end();
    if (this.shouldEncodeOverlay(hasOverlayOps)) {
      this.encodeOverlayPass(encoder, frame, {
        pixelW: size.pixelW,
        pixelH: size.pixelH,
        split,
        hasOverlayOps,
        compIdx: base.compIdx,
      });
    }
  }

  render(frame: FrameView): void {
    if (this.deviceLost) return;
    const t0 = performance.now();
    this.passProfiler.beginFrame(t0);
    const size = computeCanvasBackingSize(frame.viewportW, frame.viewportH, frame.dpr);
    syncCanvasPixelSize(this.canvas, size.pixelW, size.pixelH);
    const effectiveFrame = size.effectiveDpr === frame.dpr ? frame : { ...frame, dpr: size.effectiveDpr };
    if (effectiveFrame.tileBakeFrames && effectiveFrame.tileBakeFrames.length > 0) {
      this.bakeTileLayers(effectiveFrame.tileBakeFrames, t0);
    }

    const tComp = this.preparePasses(effectiveFrame, size, t0);
    const mainView = this.ctx.getCurrentTexture().createView();
    const tAcq = performance.now();
    const encoder = this.device.createCommandEncoder();
    this.encodeScenePasses(encoder, mainView, frame, size);
    const hasQueries = this.passProfiler.resolveAndCopy(encoder);
    const cmdBuf = encoder.finish();
    const tEnc = performance.now();
    this.submitBatch[0] = cmdBuf;
    this.device.queue.submit(this.submitBatch);
    this.submitBatch[0] = null;
    const tSub = performance.now();
    this.gpuExecTracker.trackSubmit(tSub);
    if (hasQueries) this.passProfiler.scheduleReadback();
    notifyBackdropSubscribers(
      this.canvas.parentElement,
      effectiveFrame,
      this.sampleLumaFn,
      this.liveLumaProbe.isAvailable ? this.liveProbeAdapter : undefined,
    );
    this.phaseTimings.acquireMs = tAcq - tComp;
    this.phaseTimings.encodeMs = tEnc - tAcq;
    this.phaseTimings.submitMs = tSub - tEnc;
    this.phaseTimings.totalMs = tSub - t0;
    this.lastSlowPhase = formatSlowRenderPhase(this.phaseTimings);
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
    if (!this.overlayCanvas || !this.overlayCtx) return;
    syncCanvasPixelSize(this.overlayCanvas, cfg.pixelW, cfg.pixelH);
    const overlayView = this.overlayCtx.getCurrentTexture().createView();
    const ts = this.passProfiler.passWrites("overlay");
    let pass = beginColorPass(encoder, overlayView, "clear", ts ? { transparent: true, timestampWrites: ts } : true);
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

  estimatedGpuBytes(): number {
    const bpp = this.surfaceConfig.format === "rgba16float" ? 8 : 4;
    const surfaceBytes = this.canvas.width * this.canvas.height * bpp * 2;
    const overlayBytes = this.overlayCanvas ? this.overlayCanvas.width * this.overlayCanvas.height * bpp * 2 : 0;
    return this.tileAtlas.estimatedGpuBytes() + this.strokeAtlas.estimatedGpuBytes() + surfaceBytes + overlayBytes;
  }

  dispose(): void {
    activeRenderers.delete(this);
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
    this.drawTargets.rectPipeline = this.core.rectPipeline;
    this.drawTargets.rectBindGroup = this.rectStore.bindGroup;
    this.drawTargets.inkPipeline = this.core.inkPipeline;
    this.drawTargets.inkBindGroup = this.inkStore.bindGroup;
    return encodeFrameDrawOps(encoder, args, this.drawTargets);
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
  const renderer = new WebGpuSurfaceRenderer(canvas, init.ctx, init.device, { surface: init.surface, options });
  activeRenderers.add(renderer);
  registerCanvasGpuMemoryReader(readActiveGpuMemory);
  return renderer;
}
