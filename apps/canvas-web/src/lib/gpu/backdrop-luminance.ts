/**
 * Zero-stall local backdrop perceptual-lightness estimator for free-floating Canvas chrome.
 * Evaluates a 5-point center-weighted sample in a single coarse-AABB-culled pass over `FrameView`
 * rects and cached 16x16 image lightness grids (throttled to ~15Hz during continuous panning),
 * letting floating 3D elements smoothly adapt Porcelain <-> Obsidian at negligible cost.
 */
import { IMAGE_FLOATS_PER_QUAD } from "./image-shader.ts";
import { DRAW_OP_FLOATS, DRAW_OP_IMAGE, DRAW_OP_RECT, type FrameView } from "./types.ts";
import { decodeDrawOp } from "./webgpu-helpers.ts";

export const LUMA_GRID_SIZE = 16;
const RECT_FLOATS = 12;
const HYSTERESIS_HIGH = 0.56;
const HYSTERESIS_LOW = 0.44;
const SAMPLE_THROTTLE_MS = 64;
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

interface RootProbeState {
  readonly subscribers: Set<BackdropSubscriber>;
  lastSampleMs: number;
  lastIsDark: boolean | null;
}

interface BoxGeom {
  readonly ox: number;
  readonly oy: number;
  readonly sw: number;
  readonly sh: number;
  readonly rotRad: number;
}

interface ProbeBatch {
  readonly frame: FrameView;
  readonly quadsU32: Uint32Array;
  readonly sampleImageLuma: ImageLumaSampler;
  readonly px: readonly number[];
  readonly py: readonly number[];
  readonly lums: number[];
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

const stateByRoot = new WeakMap<HTMLElement, RootProbeState>();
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

function overlapsProbeAabb(box: BoxGeom, batch: ProbeBatch): boolean {
  if (box.sw <= 0 || box.sh <= 0) return false;
  if (Math.abs(box.rotRad) <= 1e-4) {
    return (
      box.ox <= batch.maxX && box.ox + box.sw >= batch.minX && box.oy <= batch.maxY && box.oy + box.sh >= batch.minY
    );
  }
  const cx = box.ox + box.sw * 0.5;
  const cy = box.oy + box.sh * 0.5;
  const rad = Math.hypot(box.sw, box.sh) * 0.5;
  return cx - rad <= batch.maxX && cx + rad >= batch.minX && cy - rad <= batch.maxY && cy + rad >= batch.minY;
}

function hitBoxUv(wx: number, wy: number, box: BoxGeom): readonly [number, number] | null {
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

function applyRectToBatch(rects: Float32Array, base: number, batch: ProbeBatch): void {
  const a = f32(rects, base + 7);
  if (f32(rects, base + 11) >= 0.5 || a <= 0.01) return;
  const box: BoxGeom = {
    ox: f32(rects, base),
    oy: f32(rects, base + 1),
    sw: f32(rects, base + 2),
    sh: f32(rects, base + 3),
    rotRad: f32(rects, base + 9),
  };
  if (!overlapsProbeAabb(box, batch)) return;
  const rectL = linearRgbToPerceptualL(f32(rects, base + 4), f32(rects, base + 5), f32(rects, base + 6));
  for (let p = 0; p < batch.lums.length; p++) {
    if (hitBoxUv(batch.px[p] ?? 0, batch.py[p] ?? 0, box)) {
      batch.lums[p] = (batch.lums[p] ?? 0) * (1 - a) + rectL * a;
    }
  }
}

function applyImageToBatch(quads: Float32Array, base: number, batch: ProbeBatch): void {
  const a = f32(quads, base + 15, 1);
  if (a <= 0.01) return;
  const box: BoxGeom = {
    ox: f32(quads, base),
    oy: f32(quads, base + 1),
    sw: f32(quads, base + 2),
    sh: f32(quads, base + 3),
    rotRad: f32(quads, base + 8),
  };
  if (!overlapsProbeAabb(box, batch)) return;
  const texId = (batch.quadsU32[base + 11] ?? 0) & 0x007f_ffff;
  const u0 = f32(quads, base + 4);
  const v0 = f32(quads, base + 5);
  const du = f32(quads, base + 6, 1) - u0;
  const dv = f32(quads, base + 7, 1) - v0;
  for (let p = 0; p < batch.lums.length; p++) {
    const hit = hitBoxUv(batch.px[p] ?? 0, batch.py[p] ?? 0, box);
    if (!hit) continue;
    const imgL = batch.sampleImageLuma(texId, u0 + hit[0] * du, v0 + hit[1] * dv);
    if (imgL !== null) batch.lums[p] = (batch.lums[p] ?? 0) * (1 - a) + imgL * a;
  }
}

function applyOpRange(
  op: { readonly kind: number; readonly start: number; readonly count: number },
  batch: ProbeBatch,
): void {
  if (op.kind === DRAW_OP_RECT && isReadableView(batch.frame.rects)) {
    const end = Math.min(op.start + op.count, Math.floor(batch.frame.rects.length / RECT_FLOATS));
    for (let i = op.start; i < end; i++) applyRectToBatch(batch.frame.rects, i * RECT_FLOATS, batch);
  } else if (op.kind === DRAW_OP_IMAGE && isReadableView(batch.frame.imageQuads)) {
    const end = Math.min(op.start + op.count, Math.floor(batch.frame.imageQuads.length / IMAGE_FLOATS_PER_QUAD));
    for (let i = op.start; i < end; i++) applyImageToBatch(batch.frame.imageQuads, i * IMAGE_FLOATS_PER_QUAD, batch);
  }
}

function buildProbeBatch(frame: FrameView, rect: ScreenRect, sampleImageLuma: ImageLumaSampler): ProbeBatch {
  const zoom = Math.max(frame.zoom, 1e-4);
  const baseLum = frame.isDark ? 0.165 : 0.985;
  const px: number[] = [];
  const py: number[] = [];
  const lums: number[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [fx, fy] of SAMPLE_OFFSETS) {
    const wx = (rect.x + rect.w * fx) / zoom;
    const wy = (rect.y + rect.h * fy) / zoom;
    px.push(wx);
    py.push(wy);
    lums.push(baseLum);
    if (wx < minX) minX = wx;
    if (wx > maxX) maxX = wx;
    if (wy < minY) minY = wy;
    if (wy > maxY) maxY = wy;
  }
  return { frame, quadsU32: safeU32View(frame.imageQuads), sampleImageLuma, px, py, lums, minX, minY, maxX, maxY };
}

/** Estimate center-weighted perceptual lightness [0, 1] rendered behind `rect` (in canvas CSS px). */
export function estimateBackdropLuminance(
  frame: FrameView,
  rect: ScreenRect,
  sampleImageLuma: ImageLumaSampler,
): number {
  const batch = buildProbeBatch(frame, rect, sampleImageLuma);
  if (isReadableView(frame.drawOps)) {
    const ops = frame.drawOps;
    for (let off = 0; off + DRAW_OP_FLOATS <= ops.length; off += DRAW_OP_FLOATS) {
      const op = decodeDrawOp(ops, off);
      if (op.count > 0) applyOpRange(op, batch);
    }
  }
  let total = 0;
  for (let i = 0; i < SAMPLE_OFFSETS.length; i++) {
    total += (batch.lums[i] ?? 0) * (SAMPLE_OFFSETS[i]?.[2] ?? 0);
  }
  return total;
}

function subscribeBackdropLuminance(
  rootEl: HTMLElement,
  getRect: () => ScreenRect | null,
  onLuminance: (lum: number) => void,
): () => void {
  let state = stateByRoot.get(rootEl);
  if (!state) {
    state = { subscribers: new Set(), lastSampleMs: -Infinity, lastIsDark: null };
    stateByRoot.set(rootEl, state);
  }
  const sub: BackdropSubscriber = { getRect, onLuminance };
  state.subscribers.add(sub);
  return () => {
    state.subscribers.delete(sub);
    if (state.subscribers.size === 0) stateByRoot.delete(rootEl);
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

/** Notify registered floating chrome probes for `rootEl` using the just-rendered `FrameView` (throttled ~15Hz during pan). */
export function notifyBackdropSubscribers(
  rootEl: HTMLElement | null | undefined,
  frame: FrameView,
  sampleImageLuma: ImageLumaSampler,
): void {
  if (!rootEl) return;
  const state = stateByRoot.get(rootEl);
  if (!state || state.subscribers.size === 0) return;
  const now = performance.now();
  const themeFlipped = state.lastIsDark !== frame.isDark;
  if (!themeFlipped && now - state.lastSampleMs < SAMPLE_THROTTLE_MS) return;
  state.lastSampleMs = now;
  state.lastIsDark = frame.isDark;
  for (const sub of state.subscribers) {
    const rect = sub.getRect();
    if (!rect || rect.w <= 0 || rect.h <= 0) continue;
    sub.onLuminance(estimateBackdropLuminance(frame, rect, sampleImageLuma));
  }
}
