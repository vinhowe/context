import { getCanvasClientDelegates } from "../wasm/client-delegates.ts";
import type { VisibleWidget } from "../wasm/widget-types.ts";

const SLICE_ZOOM_BUCKETS = [1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32] as const;
const MAX_SLICE_ZOOM_BUCKET = 32;
const MAX_SLICE_BACKING_EDGE_PX = 3840;
const HYSTERESIS_RATIO = 0.15;
const PROMOTE_THRESHOLD = 0.85;
const OVERSCAN_FRACTION = 0.2;
const MAX_OVERSCAN_CSS_PX = 240;
const MIN_OVERSCAN_CSS_PX = 48;

function computeOverscanPx(vpSpan: number, z: number, dpr: number, maxEdge: number): number {
  const maxCssSpan = maxEdge / dpr;
  const budgetPad = (maxCssSpan - vpSpan - 2 * z) * 0.4;
  return Math.max(MIN_OVERSCAN_CSS_PX, Math.min(MAX_OVERSCAN_CSS_PX, vpSpan * OVERSCAN_FRACTION, budgetPad));
}

export type LiveWidgetPose = Pick<
  VisibleWidget,
  "screen_x" | "screen_y" | "screen_width" | "screen_height" | "zoom" | "rotation_rad"
>;

export interface LiveDrawableUvRect {
  readonly u0: number;
  readonly v0: number;
  readonly u1: number;
  readonly v1: number;
}

export const FULL_UV_RECT: LiveDrawableUvRect = { u0: 0, v0: 0, u1: 1, v1: 1 };

export interface LiveDrawableSlice {
  readonly worldW: number;
  readonly worldH: number;
  readonly cropX: number;
  readonly cropY: number;
  readonly hostCssW: number;
  readonly hostCssH: number;
  readonly rasterScale: number;
  readonly uvRect: LiveDrawableUvRect;
  readonly isFull: boolean;
}

export interface ComputeLiveSliceArgs {
  widget: LiveWidgetPose;
  viewportW: number;
  viewportH: number;
  dpr: number;
  cameraMoving: boolean;
  previous?: LiveDrawableSlice | null | undefined;
  maxBackingEdgePx?: number | undefined;
}

interface WorldBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function isFullUvRect(uv: LiveDrawableUvRect): boolean {
  return uv.u0 <= 1e-6 && uv.v0 <= 1e-6 && uv.u1 >= 1 - 1e-6 && uv.v1 >= 1 - 1e-6;
}

/** True when `outer` completely covers `inner` in normalized quad UV space `[0..1]`. */
export function uvRectCovers(outer: LiveDrawableUvRect, inner: LiveDrawableUvRect, eps = 0.002): boolean {
  return (
    outer.u0 <= inner.u0 + eps && outer.v0 <= inner.v0 + eps && outer.u1 >= inner.u1 - eps && outer.v1 >= inner.v1 - eps
  );
}

/** Project the visible screen viewport onto a quad's normalized `[0..1, 0..1]` UV space. */
export function computeVisibleQuadUvRect(
  quad: { originRelX: number; originRelY: number; worldW: number; worldH: number; rotationRad: number },
  camera: { zoom: number; viewportW: number; viewportH: number },
): LiveDrawableUvRect {
  const z = Math.max(0.01, camera.zoom);
  const sizePxX = Math.max(1e-4, quad.worldW * z);
  const sizePxY = Math.max(1e-4, quad.worldH * z);
  const centerX = (quad.originRelX + quad.worldW * 0.5) * z;
  const centerY = (quad.originRelY + quad.worldH * 0.5) * z;
  const cos = Math.cos(quad.rotationRad);
  const sin = Math.sin(quad.rotationRad);
  let minU = Number.POSITIVE_INFINITY;
  let minV = Number.POSITIVE_INFINITY;
  let maxU = Number.NEGATIVE_INFINITY;
  let maxV = Number.NEGATIVE_INFINITY;
  const xs = [0, camera.viewportW];
  const ys = [0, camera.viewportH];
  for (const sx of xs) {
    for (const sy of ys) {
      const dx = sx - centerX;
      const dy = sy - centerY;
      const u = 0.5 + (dx * cos + dy * sin) / sizePxX;
      const v = 0.5 + (-dx * sin + dy * cos) / sizePxY;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
  }
  const u0 = Math.max(0, Math.min(1, minU));
  const v0 = Math.max(0, Math.min(1, minV));
  const u1 = Math.max(u0, Math.min(1, maxU));
  const v1 = Math.max(v0, Math.min(1, maxV));
  return { u0, v0, u1, v1 };
}

/** Populate a reusable map of normalized visible UV bounds keyed by quad `texture_id`. */
export function collectVisibleQuadUvByTexId(
  quads: Float32Array,
  quadCount: number,
  camera: { zoom: number; viewportW: number; viewportH: number },
  out: Map<number, LiveDrawableUvRect>,
): void {
  out.clear();
  if (quadCount <= 0) return;
  const u32 = new Uint32Array(quads.buffer, quads.byteOffset, quads.byteLength >>> 2);
  for (let q = 0; q < quadCount; q++) {
    const base = q * 16;
    const texId = (u32[base + 11] ?? 0) & 0x007f_ffff;
    if (texId === 0) continue;
    out.set(
      texId,
      computeVisibleQuadUvRect(
        {
          originRelX: quads[base] ?? 0,
          originRelY: quads[base + 1] ?? 0,
          worldW: quads[base + 2] ?? 0,
          worldH: quads[base + 3] ?? 0,
          rotationRad: quads[base + 8] ?? 0,
        },
        camera,
      ),
    );
  }
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function sanitizePose(pose: LiveWidgetPose): LiveWidgetPose {
  return {
    screen_x: finiteOr(pose.screen_x, 0),
    screen_y: finiteOr(pose.screen_y, 0),
    screen_width: finiteOr(pose.screen_width, 1),
    screen_height: finiteOr(pose.screen_height, 1),
    zoom: finiteOr(pose.zoom, 1),
    rotation_rad: finiteOr(pose.rotation_rad, 0),
  };
}

/**
 * Remap a WebGPU quad's `uv_min`/`uv_max` so a clipped slice texture covering `[u0..u1, v0..v1]`
 * renders at its exact sub-region of the full widget quad.
 */
export function remapQuadUvsForSlice(uv: LiveDrawableUvRect): {
  uMin: number;
  vMin: number;
  uMax: number;
  vMax: number;
} {
  const u0 = finiteOr(uv.u0, 0);
  const v0 = finiteOr(uv.v0, 0);
  const u1 = finiteOr(uv.u1, 1);
  const v1 = finiteOr(uv.v1, 1);
  const uSpan = Math.max(1e-6, u1 - u0);
  const vSpan = Math.max(1e-6, v1 - v0);
  return {
    uMin: u0 === 0 ? 0 : -u0 / uSpan,
    vMin: v0 === 0 ? 0 : -v0 / vSpan,
    uMax: (1 - u0) / uSpan,
    vMax: (1 - v0) / vSpan,
  };
}

function projectViewportToWidgetWorld(
  widget: LiveWidgetPose,
  worldW: number,
  worldH: number,
  rect: { left: number; top: number; right: number; bottom: number },
): WorldBounds {
  const z = Math.max(0.01, widget.zoom);
  const cx = widget.screen_x + widget.screen_width * 0.5;
  const cy = widget.screen_y + widget.screen_height * 0.5;
  const cos = Math.cos(widget.rotation_rad);
  const sin = Math.sin(widget.rotation_rad);
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const xs = [rect.left, rect.right];
  const ys = [rect.top, rect.bottom];
  for (const px of xs) {
    for (const py of ys) {
      const dx = px - cx;
      const dy = py - cy;
      const wx = (dx * cos + dy * sin) / z + worldW * 0.5;
      const wy = (-dx * sin + dy * cos) / z + worldH * 0.5;
      if (wx < minX) minX = wx;
      if (wx > maxX) maxX = wx;
      if (wy < minY) minY = wy;
      if (wy > maxY) maxY = wy;
    }
  }
  return {
    minX: Math.max(0, Math.min(worldW, minX)),
    minY: Math.max(0, Math.min(worldH, minY)),
    maxX: Math.max(0, Math.min(worldW, maxX)),
    maxY: Math.max(0, Math.min(worldH, maxY)),
  };
}

function pickSliceScale(zoom: number, maxScale: number, previous?: number): number {
  const desired = Math.max(1, Math.min(maxScale, Number.isFinite(zoom) ? zoom : 1));
  if (previous !== undefined && previous >= 1 && previous <= maxScale) {
    if (desired >= previous * (1 - HYSTERESIS_RATIO) && desired <= previous * (1 + HYSTERESIS_RATIO)) {
      return previous;
    }
  }
  let chosen = 1;
  for (const bucket of SLICE_ZOOM_BUCKETS) {
    if (bucket > maxScale) break;
    if (desired >= bucket * PROMOTE_THRESHOLD) chosen = bucket;
  }
  return chosen;
}

function sliceCoversVisible(slice: LiveDrawableSlice, visible: WorldBounds): boolean {
  const right = slice.cropX + slice.hostCssW / slice.rasterScale;
  const bottom = slice.cropY + slice.hostCssH / slice.rasterScale;
  return (
    visible.minX >= slice.cropX - 0.5 &&
    visible.maxX <= right + 0.5 &&
    visible.minY >= slice.cropY - 0.5 &&
    visible.maxY <= bottom + 0.5
  );
}

function makeFullSlice(worldW: number, worldH: number, rasterScale: number): LiveDrawableSlice {
  return {
    worldW,
    worldH,
    cropX: 0,
    cropY: 0,
    hostCssW: Math.max(1, Math.round(worldW * rasterScale)),
    hostCssH: Math.max(1, Math.round(worldH * rasterScale)),
    rasterScale,
    uvRect: FULL_UV_RECT,
    isFull: true,
  };
}

function makeCroppedSlice(
  worldW: number,
  worldH: number,
  bounds: WorldBounds,
  cfg: { zoom: number; dpr: number; maxEdge: number; prevScale?: number | undefined },
): LiveDrawableSlice {
  const cropX = Math.max(0, Math.min(worldW - 1, Math.floor(bounds.minX)));
  const cropY = Math.max(0, Math.min(worldH - 1, Math.floor(bounds.minY)));
  const cropRight = Math.max(cropX + 1, Math.min(worldW, Math.ceil(bounds.maxX)));
  const cropBottom = Math.max(cropY + 1, Math.min(worldH, Math.ceil(bounds.maxY)));
  const cropW = cropRight - cropX;
  const cropH = cropBottom - cropY;
  const maxScale = Math.max(1, cfg.maxEdge / (Math.max(cropW, cropH) * cfg.dpr));
  const rasterScale = pickSliceScale(cfg.zoom, maxScale, cfg.prevScale);
  const hostCssW = Math.min(Math.round((worldW - cropX) * rasterScale), Math.max(1, Math.round(cropW * rasterScale)));
  const hostCssH = Math.min(Math.round((worldH - cropY) * rasterScale), Math.max(1, Math.round(cropH * rasterScale)));
  const uvRect: LiveDrawableUvRect = {
    u0: cropX / worldW,
    v0: cropY / worldH,
    u1: Math.min(1, (cropX + hostCssW / rasterScale) / worldW),
    v1: Math.min(1, (cropY + hostCssH / rasterScale) / worldH),
  };
  return { worldW, worldH, cropX, cropY, hostCssW, hostCssH, rasterScale, uvRect, isFull: isFullUvRect(uvRect) };
}

function getValidPrev(
  prev: LiveDrawableSlice | null | undefined,
  worldW: number,
  worldH: number,
): LiveDrawableSlice | null {
  return prev?.worldW === worldW && prev.worldH === worldH ? prev : null;
}

function computeOverscannedSlice(
  args: ComputeLiveSliceArgs,
  ctx: {
    worldW: number;
    worldH: number;
    z: number;
    dpr: number;
    maxEdge: number;
    vpW: number;
    vpH: number;
    visible: WorldBounds;
    fullMaxScale: number;
    prev: LiveDrawableSlice | null;
  },
): LiveDrawableSlice {
  const padX = computeOverscanPx(ctx.vpW, ctx.z, ctx.dpr, ctx.maxEdge);
  const padY = computeOverscanPx(ctx.vpH, ctx.z, ctx.dpr, ctx.maxEdge);
  const overscanned = projectViewportToWidgetWorld(args.widget, ctx.worldW, ctx.worldH, {
    left: -padX,
    top: -padY,
    right: ctx.vpW + padX,
    bottom: ctx.vpH + padY,
  });
  if (overscanned.maxX <= overscanned.minX || overscanned.maxY <= overscanned.minY) {
    return ctx.prev ?? makeFullSlice(ctx.worldW, ctx.worldH, Math.min(1, ctx.fullMaxScale));
  }
  const next = makeCroppedSlice(ctx.worldW, ctx.worldH, overscanned, {
    zoom: ctx.z,
    dpr: ctx.dpr,
    maxEdge: ctx.maxEdge,
    prevScale: ctx.prev?.rasterScale,
  });
  if (
    ctx.prev &&
    !ctx.prev.isFull &&
    ctx.prev.rasterScale === next.rasterScale &&
    sliceCoversVisible(ctx.prev, ctx.visible)
  ) {
    return ctx.prev;
  }
  return next;
}

interface RustSliceWire {
  readonly world_w: number;
  readonly world_h: number;
  readonly crop_x: number;
  readonly crop_y: number;
  readonly crop_w: number;
  readonly crop_h: number;
  readonly host_w: number;
  readonly host_h: number;
  readonly raster_scale: number;
  readonly uv_rect: LiveDrawableUvRect;
  readonly is_full: boolean;
}

function sameSliceAsPrevious(wire: RustSliceWire, prev: LiveDrawableSlice): boolean {
  return (
    wire.world_w === prev.worldW &&
    wire.world_h === prev.worldH &&
    wire.crop_x === prev.cropX &&
    wire.crop_y === prev.cropY &&
    wire.host_w === prev.hostCssW &&
    wire.host_h === prev.hostCssH &&
    wire.raster_scale === prev.rasterScale &&
    wire.is_full === prev.isFull
  );
}

function encodePreviousSlice(prev: LiveDrawableSlice): RustSliceWire {
  return {
    world_w: prev.worldW,
    world_h: prev.worldH,
    crop_x: prev.cropX,
    crop_y: prev.cropY,
    crop_w: Math.max(1, Math.round(prev.hostCssW / Math.max(1e-6, prev.rasterScale))),
    crop_h: Math.max(1, Math.round(prev.hostCssH / Math.max(1e-6, prev.rasterScale))),
    host_w: prev.hostCssW,
    host_h: prev.hostCssH,
    raster_scale: prev.rasterScale,
    uv_rect: prev.uvRect,
    is_full: prev.isFull,
  };
}

function computeLiveDrawableSliceViaWasm(
  args: ComputeLiveSliceArgs,
  wasmCompute: (requestJson: string) => string,
): LiveDrawableSlice | null {
  const raw = wasmCompute(
    JSON.stringify({
      widget: sanitizePose(args.widget),
      viewport_w: finiteOr(args.viewportW, 1),
      viewport_h: finiteOr(args.viewportH, 1),
      dpr: finiteOr(args.dpr, 1),
      camera_moving: args.cameraMoving,
      previous: args.previous ? encodePreviousSlice(args.previous) : null,
      max_backing_edge_px:
        args.maxBackingEdgePx !== undefined && Number.isFinite(args.maxBackingEdgePx) ? args.maxBackingEdgePx : null,
    }),
  );
  let wire: RustSliceWire | null;
  try {
    wire = JSON.parse(raw) as RustSliceWire | null;
  } catch {
    return null;
  }
  if (!wire) return null;
  if (args.previous && sameSliceAsPrevious(wire, args.previous)) return args.previous;
  return {
    worldW: wire.world_w,
    worldH: wire.world_h,
    cropX: wire.crop_x,
    cropY: wire.crop_y,
    hostCssW: wire.host_w,
    hostCssH: wire.host_h,
    rasterScale: wire.raster_scale,
    uvRect: wire.is_full ? FULL_UV_RECT : wire.uv_rect,
    isFull: wire.is_full,
  };
}

/**
 * Compute the viewport-clipped drawable slice and vector rasterization scale for a live HTML-in-Canvas widget.
 * Delegates to canonical Rust `canvas-client` when WASM is initialized, with an algorithmically locked TS fallback
 * for Node tests without prebuilt WASM.
 */
export function computeLiveDrawableSlice(args: ComputeLiveSliceArgs): LiveDrawableSlice {
  const wasmCompute = getCanvasClientDelegates().computeLiveWidgetSliceJson;
  if (wasmCompute) {
    const delegated = computeLiveDrawableSliceViaWasm(args, wasmCompute);
    if (delegated) return delegated;
  }
  const widget = sanitizePose(args.widget);
  const z = Math.max(0.01, widget.zoom);
  const worldW = Math.max(1, Math.round(widget.screen_width / z));
  const worldH = Math.max(1, Math.round(widget.screen_height / z));
  const dpr = Math.max(1, finiteOr(args.dpr, 1));
  const maxEdge = Math.max(256, finiteOr(args.maxBackingEdgePx, MAX_SLICE_BACKING_EDGE_PX));
  const vpW = Math.max(1, finiteOr(args.viewportW, 1));
  const vpH = Math.max(1, finiteOr(args.viewportH, 1));
  const visible = projectViewportToWidgetWorld(widget, worldW, worldH, { left: 0, top: 0, right: vpW, bottom: vpH });

  const prev = getValidPrev(args.previous, worldW, worldH);
  if (prev && args.cameraMoving && sliceCoversVisible(prev, visible)) return prev;

  const fullMaxScale = Math.max(1, maxEdge / (Math.max(worldW, worldH) * dpr));
  const desiredBucket = pickSliceScale(z, MAX_SLICE_ZOOM_BUCKET, prev?.rasterScale);
  if (desiredBucket <= fullMaxScale) return makeFullSlice(worldW, worldH, desiredBucket);

  return computeOverscannedSlice(
    { ...args, widget },
    { worldW, worldH, z, dpr, maxEdge, vpW, vpH, visible, fullMaxScale, prev },
  );
}
