/**
 * Zero-stall local backdrop perceptual-lightness estimator for free-floating Canvas chrome.
 * Evaluates a 5-point center-weighted sample against `FrameView` rects and cached 16x16 image
 * luminance grids in ~5 microseconds, letting floating 3D elements smoothly adapt Porcelain <-> Obsidian.
 */
import { IMAGE_FLOATS_PER_QUAD } from "./image-shader.ts";
import { DRAW_OP_FLOATS, DRAW_OP_IMAGE, DRAW_OP_RECT, type FrameView } from "./types.ts";
import { decodeDrawOp } from "./webgpu-helpers.ts";

export const LUMA_GRID_SIZE = 16;
const RECT_FLOATS = 12;
const HYSTERESIS_HIGH = 0.56;
const HYSTERESIS_LOW = 0.44;
const SAMPLE_OFFSETS: readonly (readonly [number, number, number])[] = [
  [0.5, 0.5, 0.36],
  [0.28, 0.28, 0.16],
  [0.72, 0.28, 0.16],
  [0.28, 0.72, 0.16],
  [0.72, 0.72, 0.16],
];

export interface ScreenRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export type ImageLumaSampler = (texId: number, u: number, v: number) => number | null;

interface BackdropSubscriber {
  getRect: () => ScreenRect | null;
  onLuminance: (lum: number) => void;
}

interface BoxGeom {
  readonly ox: number;
  readonly oy: number;
  readonly sw: number;
  readonly sh: number;
  readonly rotRad: number;
}

interface PointSampleCtx {
  readonly frame: FrameView;
  readonly quadsU32: Uint32Array;
  readonly sampleImageLuma: ImageLumaSampler;
  readonly wx: number;
  readonly wy: number;
}

const subscribersByRoot = new WeakMap<HTMLElement, Set<BackdropSubscriber>>();
const EMPTY_U32 = new Uint32Array(0);
let scratchCtx: CanvasRenderingContext2D | null | undefined;

function isReadableView(arr: Float32Array): boolean {
  return arr.byteLength > 0 && arr.buffer.byteLength >= arr.byteOffset + arr.byteLength;
}

function safeU32View(arr: Float32Array): Uint32Array {
  if (arr.byteLength < 4 || arr.buffer.byteLength < arr.byteOffset + arr.byteLength) return EMPTY_U32;
  return new Uint32Array(arr.buffer, arr.byteOffset, arr.byteLength >>> 2);
}

function getScratchCtx(): CanvasRenderingContext2D | null {
  if (scratchCtx !== undefined) return scratchCtx;
  if (typeof document === "undefined") {
    scratchCtx = null;
    return null;
  }
  const c = document.createElement("canvas");
  c.width = LUMA_GRID_SIZE;
  c.height = LUMA_GRID_SIZE;
  scratchCtx = c.getContext("2d", { willReadFrequently: true });
  return scratchCtx;
}

function srgbByteToLinear(v: number): number {
  const s = v / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

/** Convert linear sRGB into approximate OKLCH perceptual lightness L in [0, 1]. */
function linearRgbToPerceptualL(r: number, g: number, b: number): number {
  const y = Math.max(0, 0.2126 * r + 0.7152 * g + 0.0722 * b);
  return Math.min(1, Math.cbrt(y));
}

/** Downsample a decoded image/bitmap once into a 256-byte perceptual lightness grid. */
export function extractLumaGrid(source: CanvasImageSource | null | undefined): Uint8Array | null {
  if (!source) return null;
  const ctx = getScratchCtx();
  if (!ctx) return null;
  try {
    ctx.clearRect(0, 0, LUMA_GRID_SIZE, LUMA_GRID_SIZE);
    ctx.drawImage(source, 0, 0, LUMA_GRID_SIZE, LUMA_GRID_SIZE);
    const data = ctx.getImageData(0, 0, LUMA_GRID_SIZE, LUMA_GRID_SIZE).data;
    const grid = new Uint8Array(LUMA_GRID_SIZE * LUMA_GRID_SIZE);
    for (let i = 0; i < grid.length; i++) {
      const off = i * 4;
      const a = (data[off + 3] ?? 255) / 255;
      const r = srgbByteToLinear(data[off] ?? 0);
      const g = srgbByteToLinear(data[off + 1] ?? 0);
      const b = srgbByteToLinear(data[off + 2] ?? 0);
      grid[i] = Math.round(linearRgbToPerceptualL(r, g, b) * a * 255);
    }
    return grid;
  } catch {
    return null;
  }
}

/** Bilinear lookup into a 16x16 perceptual lightness grid at normalized UV coordinates. */
export function sampleLumaGrid(grid: Uint8Array, u: number, v: number): number {
  const maxIdx = LUMA_GRID_SIZE - 1;
  const gx = Math.max(0, Math.min(1, u)) * maxIdx;
  const gy = Math.max(0, Math.min(1, v)) * maxIdx;
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const x1 = Math.min(maxIdx, x0 + 1);
  const y1 = Math.min(maxIdx, y0 + 1);
  const tx = gx - x0;
  const ty = gy - y0;
  const row0 = y0 * LUMA_GRID_SIZE;
  const row1 = y1 * LUMA_GRID_SIZE;
  const top = (grid[row0 + x0] ?? 0) * (1 - tx) + (grid[row0 + x1] ?? 0) * tx;
  const bot = (grid[row1 + x0] ?? 0) * (1 - tx) + (grid[row1 + x1] ?? 0) * tx;
  return (top * (1 - ty) + bot * ty) / 255;
}

/** Decide Obsidian (dark ink) vs Porcelain (bright white) using hysteresis so mid-gray never chatters. */
export function resolveAdaptiveObsidian(
  luminance: number | null,
  currentObsidian: boolean,
  fallbackLightTheme: boolean,
): boolean {
  if (luminance === null || !Number.isFinite(luminance)) return fallbackLightTheme;
  if (luminance > HYSTERESIS_HIGH) return true;
  if (luminance < HYSTERESIS_LOW) return false;
  return currentObsidian;
}

function f32(buf: Float32Array, idx: number, fallback = 0): number {
  return buf[idx] ?? fallback;
}

function hitBoxUv(wx: number, wy: number, box: BoxGeom): readonly [number, number] | null {
  if (box.sw <= 0 || box.sh <= 0) return null;
  const dx = wx - (box.ox + box.sw * 0.5);
  const dy = wy - (box.oy + box.sh * 0.5);
  let lx = dx;
  let ly = dy;
  if (Math.abs(box.rotRad) > 1e-4) {
    const c = Math.cos(-box.rotRad);
    const s = Math.sin(-box.rotRad);
    lx = dx * c - dy * s;
    ly = dx * s + dy * c;
  }
  const u = lx / box.sw + 0.5;
  const v = ly / box.sh + 0.5;
  return u >= 0 && u <= 1 && v >= 0 && v <= 1 ? [u, v] : null;
}

function blendSingleRect(rects: Float32Array, base: number, ctx: PointSampleCtx, lum: number): number {
  const a = f32(rects, base + 7);
  if (f32(rects, base + 11) >= 0.5 || a <= 0.01) return lum;
  const box: BoxGeom = {
    ox: f32(rects, base),
    oy: f32(rects, base + 1),
    sw: f32(rects, base + 2),
    sh: f32(rects, base + 3),
    rotRad: f32(rects, base + 9),
  };
  if (!hitBoxUv(ctx.wx, ctx.wy, box)) return lum;
  const rectL = linearRgbToPerceptualL(f32(rects, base + 4), f32(rects, base + 5), f32(rects, base + 6));
  return lum * (1 - a) + rectL * a;
}

function blendSingleImage(quads: Float32Array, base: number, ctx: PointSampleCtx, lum: number): number {
  const a = f32(quads, base + 15, 1);
  if (a <= 0.01) return lum;
  const box: BoxGeom = {
    ox: f32(quads, base),
    oy: f32(quads, base + 1),
    sw: f32(quads, base + 2),
    sh: f32(quads, base + 3),
    rotRad: f32(quads, base + 8),
  };
  const hit = hitBoxUv(ctx.wx, ctx.wy, box);
  if (!hit) return lum;
  const texId = (ctx.quadsU32[base + 11] ?? 0) & 0x007f_ffff;
  const u = f32(quads, base + 4) + hit[0] * (f32(quads, base + 6, 1) - f32(quads, base + 4));
  const v = f32(quads, base + 5) + hit[1] * (f32(quads, base + 7, 1) - f32(quads, base + 5));
  const imgL = ctx.sampleImageLuma(texId, u, v);
  return imgL === null ? lum : lum * (1 - a) + imgL * a;
}

function blendOpRange(
  op: { readonly kind: number; readonly start: number; readonly count: number },
  ctx: PointSampleCtx,
  lum: number,
): number {
  let out = lum;
  if (op.kind === DRAW_OP_RECT && isReadableView(ctx.frame.rects)) {
    const end = Math.min(op.start + op.count, Math.floor(ctx.frame.rects.length / RECT_FLOATS));
    for (let i = op.start; i < end; i++) out = blendSingleRect(ctx.frame.rects, i * RECT_FLOATS, ctx, out);
  } else if (op.kind === DRAW_OP_IMAGE && isReadableView(ctx.frame.imageQuads)) {
    const end = Math.min(op.start + op.count, Math.floor(ctx.frame.imageQuads.length / IMAGE_FLOATS_PER_QUAD));
    for (let i = op.start; i < end; i++)
      out = blendSingleImage(ctx.frame.imageQuads, i * IMAGE_FLOATS_PER_QUAD, ctx, out);
  }
  return out;
}

function samplePointLuminance(ctx: PointSampleCtx): number {
  let lum = ctx.frame.isDark ? 0.165 : 0.985;
  if (!isReadableView(ctx.frame.drawOps)) return lum;
  const ops = ctx.frame.drawOps;
  for (let off = 0; off + DRAW_OP_FLOATS <= ops.length; off += DRAW_OP_FLOATS) {
    const op = decodeDrawOp(ops, off);
    if (op.count > 0) lum = blendOpRange(op, ctx, lum);
  }
  return lum;
}

/** Estimate center-weighted perceptual lightness [0, 1] rendered behind `rect` (in canvas CSS px). */
export function estimateBackdropLuminance(
  frame: FrameView,
  rect: ScreenRect,
  sampleImageLuma: ImageLumaSampler,
): number {
  const zoom = Math.max(frame.zoom, 1e-4);
  const quadsU32 = safeU32View(frame.imageQuads);
  let total = 0;
  for (const [fx, fy, weight] of SAMPLE_OFFSETS) {
    const wx = (rect.x + rect.w * fx) / zoom;
    const wy = (rect.y + rect.h * fy) / zoom;
    total += samplePointLuminance({ frame, quadsU32, sampleImageLuma, wx, wy }) * weight;
  }
  return total;
}

/** Register a floating chrome element to receive local canvas backdrop lightness updates after each rendered frame. */
function subscribeBackdropLuminance(
  rootEl: HTMLElement,
  getRect: () => ScreenRect | null,
  onLuminance: (lum: number) => void,
): () => void {
  let set = subscribersByRoot.get(rootEl);
  if (!set) {
    set = new Set();
    subscribersByRoot.set(rootEl, set);
  }
  const sub: BackdropSubscriber = { getRect, onLuminance };
  set.add(sub);
  return () => {
    set.delete(sub);
    if (set.size === 0) subscribersByRoot.delete(rootEl);
  };
}

/** Observe local canvas backdrop lightness behind `el` (scoped to nearest `[data-canvas-root]`) with cached rect measurement. */
export function observeElementBackdrop(el: HTMLElement | undefined, onLuminance: (lum: number) => void): () => void {
  const rootEl = el?.closest<HTMLElement>("[data-canvas-root]") ?? null;
  if (!el || !rootEl) return () => undefined;
  let cachedRect: ScreenRect | null = null;
  const measure = (): void => {
    const rr = rootEl.getBoundingClientRect();
    const lr = el.getBoundingClientRect();
    if (lr.width > 0 && lr.height > 0) {
      cachedRect = { x: lr.left - rr.left, y: lr.top - rr.top, w: lr.width, h: lr.height };
    }
  };
  const resizeObs = new ResizeObserver(measure);
  resizeObs.observe(rootEl);
  resizeObs.observe(el);
  measure();
  const unsub = subscribeBackdropLuminance(rootEl, () => cachedRect, onLuminance);
  return () => {
    resizeObs.disconnect();
    unsub();
  };
}

/** Notify registered floating chrome probes for `rootEl` using the just-rendered `FrameView`. */
export function notifyBackdropSubscribers(
  rootEl: HTMLElement | null | undefined,
  frame: FrameView,
  sampleImageLuma: ImageLumaSampler,
): void {
  if (!rootEl) return;
  const set = subscribersByRoot.get(rootEl);
  if (!set || set.size === 0) return;
  for (const sub of set) {
    const rect = sub.getRect();
    if (!rect || rect.w <= 0 || rect.h <= 0) continue;
    sub.onLuminance(estimateBackdropLuminance(frame, rect, sampleImageLuma));
  }
}
