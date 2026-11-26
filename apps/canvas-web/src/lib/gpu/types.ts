export type RendererBackend = "booting" | "webgpu" | "fallback";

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
  inkBatches: Float32Array;
  reticle: HoverReticle | null;
}

export interface SurfaceRenderer {
  readonly backend: "webgpu" | "fallback";
  render(frame: FrameView): void;
  dispose(): void;
}

export const RECT_FLOATS_PER_INSTANCE = 12;
export const INK_FLOATS_PER_SEGMENT = 12;
export const INK_FLOATS_PER_BATCH = 8;
