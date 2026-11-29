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
  drawOps: Float32Array;
  reticle: HoverReticle | null;
}

export interface SurfaceRenderer {
  readonly backend: "webgpu";
  render(frame: FrameView): void;
  dispose(): void;
}

export const DRAW_OP_FLOATS = 8;
export const DRAW_OP_RECT = 0;
export const DRAW_OP_INK = 1;
export const DRAW_OP_GLYPH = 2;
export const DRAW_OP_IMAGE = 3;
