import type { IconMeshRange } from "./toolbar-3d-mesh.ts";

// Minimal structural WebGPU types (matching repo convention without requiring @webgpu/types)
export interface GpuBuffer {
  destroy(): void;
}
export interface GpuTexture {
  createView(): unknown;
  destroy(): void;
}
export interface GpuPipeline {
  getBindGroupLayout(index: number): unknown;
}
interface GpuRenderPass {
  setPipeline(pipeline: GpuPipeline): void;
  setBindGroup(index: number, group: unknown): void;
  setVertexBuffer(slot: number, buffer: GpuBuffer): void;
  setIndexBuffer(buffer: GpuBuffer, format: "uint16" | "uint32"): void;
  draw(vertexCount: number, instanceCount?: number, firstVertex?: number, firstInstance?: number): void;
  drawIndexed(
    indexCount: number,
    instanceCount?: number,
    firstIndex?: number,
    baseVertex?: number,
    firstInstance?: number,
  ): void;
  end(): void;
}
interface GpuComputePass {
  setPipeline(pipeline: GpuPipeline): void;
  setBindGroup(index: number, group: unknown): void;
  dispatchWorkgroups(x: number, y?: number, z?: number): void;
  end(): void;
}
interface GpuCommandEncoder {
  beginRenderPass(desc: unknown): GpuRenderPass;
  beginComputePass(): GpuComputePass;
  finish(): unknown;
}
export interface GpuDevice {
  readonly lost?: Promise<{ reason?: string; message?: string } | undefined>;
  queue: {
    writeBuffer(buffer: GpuBuffer, offset: number, data: ArrayBufferView): void;
    submit(commands: unknown[]): void;
  };
  createShaderModule(desc: { code: string }): unknown;
  createRenderPipeline(desc: unknown): GpuPipeline;
  createComputePipeline(desc: unknown): GpuPipeline;
  createBuffer(desc: { size: number; usage: number }): GpuBuffer;
  createTexture(desc: { size: [number, number]; format: string; usage: number; sampleCount?: number }): GpuTexture;
  createSampler(desc: { magFilter: string; minFilter: string; addressModeU: string; addressModeV: string }): unknown;
  createBindGroup(desc: unknown): unknown;
  createCommandEncoder(): GpuCommandEncoder;
  destroy(): void;
}
export interface GpuContext {
  configure(desc: { device: GpuDevice; format: string; alphaMode: string }): void;
  getCurrentTexture(): { createView(): unknown };
}

export interface ToolbarGpuState {
  readonly device: GpuDevice;
  readonly format: string;
  readonly ctx: GpuContext;
  readonly shadowPipe: GpuPipeline;
  readonly meshDepthPipe: GpuPipeline;
  readonly meshPipe: GpuPipeline;
  readonly shadowBG: unknown;
  readonly meshDepthBG: unknown;
  readonly meshBG: unknown;
  readonly instBuf: GpuBuffer;
  readonly globalsBuf: GpuBuffer;
  readonly meshVertBuf: GpuBuffer;
  readonly meshIdxBuf: GpuBuffer;
  readonly shadowAtlas: GpuTexture;
  readonly ranges: readonly IconMeshRange[];
  readonly onDeviceLost: (cb: (reason: string) => void) => () => void;
  readonly releaseDevice: () => void;
}

// WebGPU usage bitflags (standard spec constants)
export const BUF_VERTEX = 0x0020;
export const BUF_INDEX = 0x0010;
export const BUF_UNIFORM = 0x0040;
export const BUF_STORAGE = 0x0080;
export const BUF_COPY_DST = 0x0008;
export const TEX_BINDING = 0x0004;
export const TEX_RENDER_ATTACHMENT = 0x0010;

// Approved interactive feel constants
export const MAX_TILT_RAD = (25 * Math.PI) / 180;
export const LIGHT_FOLLOW = 0.65;
export const PERSP_FACTOR = Math.tan(((14 * Math.PI) / 180) * 0.5);
export const SHADOW_OPACITY = 1.0;
export const SHADOW_SOFTNESS = 5.0;
export const SHADOW_SPRING_K = 240;
export const SHADOW_SPRING_D = 2 * Math.sqrt(SHADOW_SPRING_K);
export const SHADOW_ATLAS_SIZE = 512;
export const SHADOW_ATLAS_GRID = 4;

// Overhead-left base light matching Context app icon (-112 deg)
const BASE_ANG = (-112 * Math.PI) / 180;
export const BASE_LX = Math.cos(BASE_ANG) * 0.66;
export const BASE_LY = Math.sin(BASE_ANG) * 0.66;
export const BASE_LZ = 0.75;
export const FIX_SH_LX = 0.0;
export const FIX_SH_LY = -0.56;

export interface SpringAxis {
  v: number;
  vel: number;
}

export interface SpringParams {
  readonly k: number;
  readonly d: number;
  readonly epsV: number;
  readonly epsVel: number;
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

export function stepAxis(axis: SpringAxis, target: number, p: SpringParams, dt: number): boolean {
  const a = (target - axis.v) * p.k - axis.vel * p.d;
  axis.vel += a * dt;
  axis.v += axis.vel * dt;
  return Math.abs(axis.v - target) > p.epsV || Math.abs(axis.vel) > p.epsVel;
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
