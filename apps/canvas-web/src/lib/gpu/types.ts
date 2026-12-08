import type { ImageAssetDescriptor } from "../wasm/types.ts";
import type { DrawableActivityTier } from "./live-drawable-scheduler.ts";
import type { LiveDrawableUvRect } from "./live-drawable-slice.ts";

export interface HoverReticle {
  x: number;
  y: number;
  radius: number;
  kind: "pen" | "eraser";
  r: number;
  g: number;
  b: number;
  a: number;
}

export type MediaAssetStatus = "loading" | "loaded" | "missing" | "error";

export interface MediaRenderContext {
  boardId?: string | undefined;
  isGuest?: boolean | undefined;
  onAssetReady?: (() => void) | undefined;
  onAssetStatusChange?: ((sha256: string, pageIndex: number | undefined, status: MediaAssetStatus) => void) | undefined;
  getImageAssetDataUrl?: ((textureId: number) => string | null) | undefined;
}

export interface TileBakeFrameView {
  readonly layer: number;
  readonly tilePx: number;
  readonly originX: number;
  readonly originY: number;
  readonly viewportW: number;
  readonly viewportH: number;
  readonly zoom: number;
  readonly dpr: number;
  readonly isDark: boolean;
  readonly rects: Float32Array;
  readonly inkSegments: Float32Array;
  readonly drawOps: Float32Array;
  readonly glyphs: Float32Array;
  readonly slugCurves: Float32Array;
  readonly slugBands: Uint32Array;
  readonly slugEpoch: bigint;
  readonly imageQuads: Float32Array;
  readonly imageAssets: readonly ImageAssetDescriptor[];
  readonly imageAssetsEpoch: bigint;
  readonly tileCompositeQuads?: Float32Array | undefined;
}

export interface FrameView {
  originX: number;
  originY: number;
  zoom: number;
  viewportW: number;
  viewportH: number;
  dpr: number;
  isDark: boolean;
  anchorOffsetRelX?: number | undefined;
  anchorOffsetRelY?: number | undefined;
  staticEpoch?: bigint | undefined;
  staticRectFloats?: number | undefined;
  staticInkFloats?: number | undefined;
  staticGlyphFloats?: number | undefined;
  staticImageQuadFloats?: number | undefined;
  tileCompositeQuads?: Float32Array | undefined;
  tileBakeFrames?: readonly TileBakeFrameView[] | undefined;
  rects: Float32Array;
  inkSegments: Float32Array;
  drawOps: Float32Array;
  overlayDrawOpStart?: number | undefined;
  glyphs: Float32Array;
  slugCurves: Float32Array;
  slugBands: Uint32Array;
  slugEpoch: bigint;
  imageQuads: Float32Array;
  imageAssets: readonly ImageAssetDescriptor[];
  imageAssetsEpoch: bigint;
  reticle: HoverReticle | null;
}

export interface RendererDiagnostics {
  readonly backend: "webgpu";
  readonly surfaceFormat: string;
  readonly isLinear: boolean;
  readonly toneMappingMode: "extended" | "standard";
  readonly supportsHtmlInCanvas: boolean;
  readonly liveHtmlInCanvasCount?: number | undefined;
  readonly overlayConfigured: boolean;
  readonly overlayActive: boolean;
  readonly lastOverlaySplit: number;
  readonly lastDrawOpCount: number;
  readonly liveFrames: {
    readonly activeCount: number;
    readonly videoUploads: number;
    readonly failedUploads: number;
    readonly lastUploadError: string | null;
  };
  readonly gpuErrorCount: number;
  readonly lastGpuError: string | null;
  readonly deviceLostReason: string | null;
  readonly gpuPassBreakdown?: string | null | undefined;
}

export interface SurfaceRenderer {
  readonly backend: "webgpu";
  readonly supportsHtmlInCanvas?: boolean | undefined;
  readonly isLinearSurface?: boolean | undefined;
  readonly isHdrSurface?: boolean | undefined;
  render(frame: FrameView): void;
  lastSlowRenderPhase?(): string | null;
  lastGpuPassBreakdown?(): string | null;
  setGpuExecCallback?(cb: ((execMs: number) => void) | null): void;
  diagnostics?(): RendererDiagnostics;
  setOverlayCanvas?(canvas: HTMLCanvasElement | null): void;
  setOnDeviceLost?(cb: ((reason: string) => void) | null): void;
  setOnTilePoolInvalidated?(cb: (() => void) | null): void;
  setMediaContext?(ctx: MediaRenderContext): void;
  registerLiveWidgetElement?(nodeId: string, element: HTMLElement, opts?: { waitForReady?: boolean }): void;
  setLiveWidgetReady?(nodeId: string, ready: boolean): void;
  unregisterLiveWidgetElement?(nodeId: string, element: HTMLElement): void;
  setLiveWidgetSlice?(nodeId: string, uvRect: LiveDrawableUvRect): void;
  notifyLiveWidgetRepaint?(nodeId: string): void;
  setLiveWidgetsYielded?(yielded: boolean): void;
  setLiveWidgetTier?(nodeId: string, tier: DrawableActivityTier): void;
  captureLiveWidgetSnapshot?(nodeId: string): Promise<string | null> | null;
  uploadLiveVideoFrame?(frameId: string, videoFrame: VideoFrame, seq: number, uvRect?: LiveDrawableUvRect): void;
  evictLiveFrame?(frameId: string): void;
  retainLiveFrames?(activeIds: ReadonlySet<string>): void;
  dispose(): void;
}

export const DRAW_OP_FLOATS = 8;
export const DRAW_OP_RECT = 0;
export const DRAW_OP_INK = 1;
export const DRAW_OP_GLYPH = 2;
export const DRAW_OP_IMAGE = 3;
