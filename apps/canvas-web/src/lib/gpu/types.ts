import type { LiveAppFrameBitmap } from "../live-frames.ts";
import type { ImageAssetDescriptor } from "../wasm/types.ts";
import type { WidgetHtmlSource } from "./html-in-canvas.ts";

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
}

export interface FrameView {
  originX: number;
  originY: number;
  zoom: number;
  viewportW: number;
  viewportH: number;
  dpr: number;
  isDark: boolean;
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
    readonly bitmapUploads: number;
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
  setMediaContext?(ctx: MediaRenderContext): void;
  setWidgetSources?(sources: ReadonlyMap<string, WidgetHtmlSource>): void;
  registerLiveWidgetElement?(nodeId: string, iframe: HTMLIFrameElement): void;
  unregisterLiveWidgetElement?(nodeId: string, iframe: HTMLIFrameElement): void;
  notifyLiveWidgetRepaint?(nodeId: string): void;
  uploadLiveFrame?(frame: LiveAppFrameBitmap): void;
  uploadLiveVideoFrame?(frameId: string, videoFrame: VideoFrame, seq: number): void;
  evictLiveFrame?(frameId: string): void;
  retainLiveFrames?(activeIds: ReadonlySet<string>): void;
  dispose(): void;
}

export const DRAW_OP_FLOATS = 8;
export const DRAW_OP_RECT = 0;
export const DRAW_OP_INK = 1;
export const DRAW_OP_GLYPH = 2;
export const DRAW_OP_IMAGE = 3;
