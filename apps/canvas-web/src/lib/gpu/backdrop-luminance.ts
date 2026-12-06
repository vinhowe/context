/**
 * Zero-stall local backdrop perceptual-lightness estimator for free-floating Canvas chrome.
 * Evaluates a 5-point center-weighted sample in a coarse-AABB-culled pass over `FrameView`
 * rects, 32x32 image lightness grids, and async live-widget probes (~15Hz + trailing settle).
 */
import { staticCall } from "../wasm/client-delegates.ts";
import { IMAGE_FLOATS_PER_QUAD } from "./image-shader.ts";
import type { LiveProbeStatus, LiveSamplePoint, LiveTextureSlot } from "./live-luma-probe.ts";
import { linearRgbToPerceptualL } from "./luma-grid.ts";
import { DRAW_OP_FLOATS, DRAW_OP_IMAGE, DRAW_OP_RECT, type FrameView } from "./types.ts";
import { decodeDrawOp } from "./webgpu-helpers.ts";

const RECT_FLOATS = 12;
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

export interface BackdropLiveProbe {
  readonly getSlot: (texId: number) => LiveTextureSlot | null;
  readonly dispatch: (
    slot: LiveTextureSlot,
    pts: readonly LiveSamplePoint[],
    onResult: (luma: number) => void,
  ) => LiveProbeStatus;
}

interface LiveOverlapHit {
  readonly slot: LiveTextureSlot;
  readonly alpha: number;
  readonly hitIndices: readonly number[];
  readonly points: readonly LiveSamplePoint[];
}

interface BackdropSubscriber {
  getRect: () => ScreenRect | null;
  onLuminance: (lum: number) => void;
}

interface PendingNotify {
  readonly frame: FrameView;
  readonly hadOps: boolean;
  readonly sampleImageLuma: ImageLumaSampler;
  readonly liveProbe: BackdropLiveProbe | undefined;
}

interface RootProbeState {
  readonly subscribers: Set<BackdropSubscriber>;
  lastSampleMs: number;
  lastIsDark: boolean | null;
  pending: PendingNotify | null;
  trailingTimer: ReturnType<typeof setTimeout> | null;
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
  readonly liveProbe: BackdropLiveProbe | undefined;
  readonly px: readonly number[];
  readonly py: readonly number[];
  readonly lums: number[];
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  liveHit: LiveOverlapHit | null;
}

const stateByRoot = new WeakMap<HTMLElement, RootProbeState>();
const EMPTY_U32 = new Uint32Array(0);

function isReadableView(arr: Float32Array): boolean {
  return arr.byteLength > 0 && arr.buffer.byteLength >= arr.byteOffset + arr.byteLength;
}

function safeU32View(arr: Float32Array): Uint32Array {
  if (arr.byteLength < 4 || arr.buffer.byteLength < arr.byteOffset + arr.byteLength) return EMPTY_U32;
  return new Uint32Array(arr.buffer, arr.byteOffset, arr.byteLength >>> 2);
}

/** Decide Obsidian (dark ink) vs Porcelain (bright white) using canonical Rust hysteresis so mid-gray never chatters. */
export function resolveAdaptiveObsidian(
  luminance: number | null,
  currentObsidian: boolean,
  fallbackLightTheme: boolean,
): boolean {
  return staticCall<boolean>("resolve_adaptive_obsidian", {
    luminance: luminance ?? null,
    current_obsidian: currentObsidian,
    fallback_light_theme: fallbackLightTheme,
  });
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

function blendSample(lums: number[], idx: number, lum: number, alpha: number): void {
  lums[idx] = (lums[idx] ?? 0) * (1 - alpha) + lum * alpha;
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
  let hits = 0;
  for (let p = 0; p < batch.lums.length; p++) {
    if (hitBoxUv(batch.px[p] ?? 0, batch.py[p] ?? 0, box)) {
      blendSample(batch.lums, p, rectL, a);
      hits++;
    }
  }
  if (a >= 0.95 && hits === batch.lums.length) batch.liveHit = null;
}

function recordLiveSample(
  liveSlot: LiveTextureSlot | null,
  idx: number,
  uv: readonly [number, number],
  out: { indices: number[]; pts: LiveSamplePoint[] },
): void {
  if (!liveSlot) return;
  out.indices.push(idx);
  out.pts.push({ u: uv[0], v: uv[1], weight: SAMPLE_OFFSETS[idx]?.[2] ?? 0 });
}

function collectImageSampleHits(
  box: BoxGeom,
  uv: { readonly u0: number; readonly v0: number; readonly du: number; readonly dv: number },
  tex: { readonly texId: number; readonly alpha: number; readonly liveSlot: LiveTextureSlot | null },
  batch: ProbeBatch,
): void {
  const live = { indices: [] as number[], pts: [] as LiveSamplePoint[] };
  for (let p = 0; p < batch.lums.length; p++) {
    const hit = hitBoxUv(batch.px[p] ?? 0, batch.py[p] ?? 0, box);
    if (!hit) continue;
    const u = uv.u0 + hit[0] * uv.du;
    const v = uv.v0 + hit[1] * uv.dv;
    recordLiveSample(tex.liveSlot, p, [u, v], live);
    const imgL = batch.sampleImageLuma(tex.texId, u, v);
    if (imgL !== null) blendSample(batch.lums, p, imgL, tex.alpha);
  }
  if (tex.liveSlot && live.pts.length > 0) {
    batch.liveHit = { slot: tex.liveSlot, alpha: tex.alpha, hitIndices: live.indices, points: live.pts };
  }
}

function applyImageToBatch(quads: Float32Array, base: number, batch: ProbeBatch): void {
  const alpha = f32(quads, base + 15, 1);
  if (alpha <= 0.01) return;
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
  const liveSlot = batch.liveProbe?.getSlot(texId) ?? null;
  collectImageSampleHits(box, { u0, v0, du, dv }, { texId, alpha, liveSlot }, batch);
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

function buildProbeBatch(
  frame: FrameView,
  rect: ScreenRect,
  sampleImageLuma: ImageLumaSampler,
  liveProbe?: BackdropLiveProbe,
): ProbeBatch {
  const zoom = Math.max(frame.zoom, 1e-4);
  const baseLum = frame.isDark ? 0.165 : 0.985;
  const px: number[] = [];
  const py: number[] = [];
  const lums: number[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const ax = frame.anchorOffsetRelX ?? 0;
  const ay = frame.anchorOffsetRelY ?? 0;
  for (const [fx, fy] of SAMPLE_OFFSETS) {
    const wx = (rect.x + rect.w * fx) / zoom - ax;
    const wy = (rect.y + rect.h * fy) / zoom - ay;
    px.push(wx);
    py.push(wy);
    lums.push(baseLum);
    if (wx < minX) minX = wx;
    if (wx > maxX) maxX = wx;
    if (wy < minY) minY = wy;
    if (wy > maxY) maxY = wy;
  }
  return {
    frame,
    quadsU32: safeU32View(frame.imageQuads),
    sampleImageLuma,
    liveProbe,
    px,
    py,
    lums,
    minX,
    minY,
    maxX,
    maxY,
    liveHit: null,
  };
}

function evaluateProbeBatch(batch: ProbeBatch): number {
  if (isReadableView(batch.frame.drawOps)) {
    const ops = batch.frame.drawOps;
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

/** Estimate center-weighted perceptual lightness [0, 1] rendered behind `rect` (in canvas CSS px). */
export function estimateBackdropLuminance(
  frame: FrameView,
  rect: ScreenRect,
  sampleImageLuma: ImageLumaSampler,
): number {
  return evaluateProbeBatch(buildProbeBatch(frame, rect, sampleImageLuma));
}

function dispatchLiveProbeHit(batch: ProbeBatch, sub: BackdropSubscriber): LiveProbeStatus {
  const hit = batch.liveHit;
  if (!hit || !batch.liveProbe) return "unavailable";
  const hitSet = new Set(hit.hitIndices);
  let unhitWeighted = 0;
  let hitUnderWeighted = 0;
  let hitWeightSum = 0;
  for (let i = 0; i < SAMPLE_OFFSETS.length; i++) {
    const w = SAMPLE_OFFSETS[i]?.[2] ?? 0;
    const lum = batch.lums[i] ?? 0;
    if (hitSet.has(i)) {
      hitUnderWeighted += lum * (1 - hit.alpha) * w;
      hitWeightSum += w;
    } else {
      unhitWeighted += lum * w;
    }
  }
  return batch.liveProbe.dispatch(hit.slot, hit.points, (liveLuma) => {
    sub.onLuminance(unhitWeighted + hitUnderWeighted + hitWeightSum * hit.alpha * liveLuma);
  });
}

function runSubscribers(state: RootProbeState, payload: PendingNotify): void {
  state.lastSampleMs = performance.now();
  state.lastIsDark = payload.frame.isDark;
  for (const sub of state.subscribers) {
    const rect = sub.getRect();
    if (!rect || rect.w <= 0 || rect.h <= 0) continue;
    const batch = buildProbeBatch(payload.frame, rect, payload.sampleImageLuma, payload.liveProbe);
    const cpuLum = evaluateProbeBatch(batch);
    if (dispatchLiveProbeHit(batch, sub) === "unavailable") {
      sub.onLuminance(cpuLum);
    }
  }
}

function clearTrailingTimer(state: RootProbeState): void {
  if (state.trailingTimer !== null) {
    clearTimeout(state.trailingTimer);
    state.trailingTimer = null;
  }
  state.pending = null;
}

function subscribeBackdropLuminance(
  rootEl: HTMLElement,
  getRect: () => ScreenRect | null,
  onLuminance: (lum: number) => void,
): () => void {
  let state = stateByRoot.get(rootEl);
  if (!state) {
    state = { subscribers: new Set(), lastSampleMs: -Infinity, lastIsDark: null, pending: null, trailingTimer: null };
    stateByRoot.set(rootEl, state);
  }
  const sub: BackdropSubscriber = { getRect, onLuminance };
  state.subscribers.add(sub);
  return () => {
    state.subscribers.delete(sub);
    if (state.subscribers.size === 0) {
      clearTrailingTimer(state);
      stateByRoot.delete(rootEl);
    }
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

/** Notify registered floating chrome probes for `rootEl` (throttled ~15Hz during pan with trailing settle flush). */
export function notifyBackdropSubscribers(
  rootEl: HTMLElement | null | undefined,
  frame: FrameView,
  sampleImageLuma: ImageLumaSampler,
  liveProbe?: BackdropLiveProbe,
): void {
  if (!rootEl) return;
  const state = stateByRoot.get(rootEl);
  if (!state || state.subscribers.size === 0) return;
  const now = performance.now();
  const elapsed = now - state.lastSampleMs;
  const themeFlipped = state.lastIsDark !== frame.isDark;
  const payload: PendingNotify = { frame, hadOps: frame.drawOps.byteLength > 0, sampleImageLuma, liveProbe };
  if (!themeFlipped && elapsed < SAMPLE_THROTTLE_MS) {
    state.pending = payload;
    state.trailingTimer ??= setTimeout(
      () => {
        state.trailingTimer = null;
        const next = state.pending;
        state.pending = null;
        if (!next || state.subscribers.size === 0) return;
        if (next.hadOps && !isReadableView(next.frame.drawOps)) return;
        runSubscribers(state, next);
      },
      Math.max(1, Math.ceil(SAMPLE_THROTTLE_MS - elapsed)),
    );
    return;
  }
  clearTrailingTimer(state);
  runSubscribers(state, payload);
}
