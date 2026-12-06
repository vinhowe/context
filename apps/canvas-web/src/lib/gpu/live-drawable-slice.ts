import { staticCall } from "../wasm/client-delegates.ts";
import type { VisibleWidget } from "../wasm/widget-types.ts";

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

function finiteOr(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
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
  for (const sx of [0, camera.viewportW]) {
    for (const sy of [0, camera.viewportH]) {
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
  return { u0, v0, u1: Math.max(u0, Math.min(1, maxU)), v1: Math.max(v0, Math.min(1, maxV)) };
}

function decodeQuadPose(quads: Float32Array, base: number, ax: number, ay: number) {
  return {
    originRelX: (quads[base] ?? 0) + ax,
    originRelY: (quads[base + 1] ?? 0) + ay,
    worldW: quads[base + 2] ?? 0,
    worldH: quads[base + 3] ?? 0,
    rotationRad: quads[base + 8] ?? 0,
  };
}

/** Populate a reusable map of normalized visible UV bounds keyed by quad `texture_id`. */
export function collectVisibleQuadUvByTexId(
  quads: Float32Array,
  quadCount: number,
  camera: {
    zoom: number;
    viewportW: number;
    viewportH: number;
    anchorOffsetRelX?: number | undefined;
    anchorOffsetRelY?: number | undefined;
  },
  out: Map<number, LiveDrawableUvRect>,
): void {
  out.clear();
  if (quadCount <= 0) return;
  const ax = camera.anchorOffsetRelX ?? 0;
  const ay = camera.anchorOffsetRelY ?? 0;
  const u32 = new Uint32Array(quads.buffer, quads.byteOffset, quads.byteLength >>> 2);
  for (let q = 0; q < quadCount; q++) {
    const base = q * 16;
    const texId = (u32[base + 11] ?? 0) & 0x007f_ffff;
    if (texId === 0) continue;
    out.set(texId, computeVisibleQuadUvRect(decodeQuadPose(quads, base, ax, ay), camera));
  }
}

/** Remap a WebGPU quad's `uv_min`/`uv_max` so a clipped slice texture renders at its exact sub-region. */
export function remapQuadUvsForSlice(uv: LiveDrawableUvRect): {
  uMin: number;
  vMin: number;
  uMax: number;
  vMax: number;
} {
  const u0 = Math.max(0, Math.min(1, finiteOr(uv.u0, 0)));
  const v0 = Math.max(0, Math.min(1, finiteOr(uv.v0, 0)));
  const u1 = Math.max(u0, Math.min(1, finiteOr(uv.u1, 1)));
  const v1 = Math.max(v0, Math.min(1, finiteOr(uv.v1, 1)));
  const uSpan = Math.max(1e-6, u1 - u0);
  const vSpan = Math.max(1e-6, v1 - v0);
  return {
    uMin: u0 === 0 ? 0 : -u0 / uSpan,
    vMin: v0 === 0 ? 0 : -v0 / vSpan,
    uMax: (1 - u0) / uSpan,
    vMax: (1 - v0) / vSpan,
  };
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

/**
 * Compute the viewport-clipped drawable slice and vector rasterization scale for a live HTML-in-Canvas widget
 * via canonical Rust `canvas-client::live_widget_slice`.
 */
export function computeLiveDrawableSlice(args: ComputeLiveSliceArgs): LiveDrawableSlice {
  const wire = staticCall<RustSliceWire | null>("compute_live_widget_slice", {
    request_json: JSON.stringify({
      widget: sanitizePose(args.widget),
      viewport_w: finiteOr(args.viewportW, 1),
      viewport_h: finiteOr(args.viewportH, 1),
      dpr: finiteOr(args.dpr, 1),
      camera_moving: args.cameraMoving,
      previous: args.previous ? encodePreviousSlice(args.previous) : null,
      max_backing_edge_px:
        args.maxBackingEdgePx !== undefined && Number.isFinite(args.maxBackingEdgePx) ? args.maxBackingEdgePx : null,
    }),
  });
  if (!wire) {
    throw new Error("canvas-client compute_live_widget_slice returned null");
  }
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
