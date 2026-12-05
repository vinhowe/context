import type { IconMeshRange } from "./toolbar-3d-mesh.ts";
import type {
  GpuBufferLike,
  GpuCanvasContextLike,
  GpuDeviceLike,
  GpuPipelineLike,
  GpuTextureLike,
} from "./webgpu-types.ts";

export interface ToolbarGpuState {
  readonly device: GpuDeviceLike;
  readonly format: string;
  readonly ctx: GpuCanvasContextLike;
  readonly shadowPipe: GpuPipelineLike;
  readonly meshDepthPipe: GpuPipelineLike;
  readonly meshPipe: GpuPipelineLike;
  readonly shadowBG: unknown;
  readonly meshDepthBG: unknown;
  readonly meshBG: unknown;
  readonly instBuf: GpuBufferLike;
  readonly globalsBuf: GpuBufferLike;
  readonly meshVertBuf: GpuBufferLike;
  readonly meshIdxBuf: GpuBufferLike;
  readonly shadowAtlas: GpuTextureLike;
  readonly ranges: readonly IconMeshRange[];
  readonly onDeviceLost: (cb: (reason: string) => void) => () => void;
  readonly releaseDevice: () => void;
}

// Approved interactive feel constants
export const SHADOW_OPACITY = 1.0;
export const SHADOW_SOFTNESS = 5.0;
export const SHADOW_ATLAS_SIZE = 512;
export const SHADOW_ATLAS_GRID = 4;

const FIX_SH_LX = 0.0;
const FIX_SH_LY = -0.56;

export interface SpringAxis {
  v: number;
  vel: number;
}

export interface IconSpring {
  rx: SpringAxis;
  ry: SpringAxis;
  lift: SpringAxis;
  press: SpringAxis;
  yOff: SpringAxis;
  scale: SpringAxis;
  shLx: SpringAxis;
  shLy: SpringAxis;
  inv: SpringAxis;
  awake: SpringAxis;
  pressed: boolean;
}

export interface ButtonMetric {
  cx: number;
  cy: number;
  quadSz: number;
  pageCx: number;
  pageCy: number;
  size: number;
}

export function createIconSpring(): IconSpring {
  return {
    rx: { v: 0, vel: 0 },
    ry: { v: 0, vel: 0 },
    lift: { v: 0, vel: 0 },
    press: { v: 0, vel: 0 },
    yOff: { v: 0, vel: 0 },
    scale: { v: 0.96, vel: 0 },
    shLx: { v: FIX_SH_LX, vel: 0 },
    shLy: { v: FIX_SH_LY, vel: 0 },
    inv: { v: 0, vel: 0 },
    awake: { v: 0.35, vel: 0 },
    pressed: false,
  };
}

export function detectLightTheme(): boolean {
  if (typeof document === "undefined") return false;
  const root = document.documentElement;
  const attr = root.getAttribute("data-theme");
  if (attr === "light") return true;
  if (attr === "dark") return false;
  if (root.classList.contains("dark")) return false;
  if (root.classList.contains("light")) return true;
  return typeof globalThis.matchMedia === "function"
    ? !globalThis.matchMedia("(prefers-color-scheme: dark)").matches
    : true;
}
