import type { ToolbarIconMeta } from "#lib/gpu/toolbar-3d-curves";
import {
  BASE_LX,
  BASE_LY,
  BASE_LZ,
  type ButtonMetric,
  FIX_SH_LX,
  FIX_SH_LY,
  type IconSpring,
  LIGHT_FOLLOW,
  MAX_TILT_RAD,
  PERSP_FACTOR,
  SHADOW_SPRING_D,
  SHADOW_SPRING_K,
  type SpringParams,
  stepAxis,
} from "#lib/gpu/toolbar-3d-types";

const ROT_SPRING: SpringParams = { k: 230, d: 19, epsV: 2e-4, epsVel: 1e-3 };
const LIFT_SPRING: SpringParams = { k: 260, d: 20, epsV: 5e-4, epsVel: 2e-3 };
const PRESS_SPRING: SpringParams = { k: 420, d: 26, epsV: 5e-4, epsVel: 2e-3 };
const YOFF_SPRING: SpringParams = { k: 250, d: 21, epsV: 1e-2, epsVel: 5e-2 };
const SCALE_SPRING: SpringParams = { k: 250, d: 21, epsV: 5e-4, epsVel: 2e-3 };
const SH_SPRING: SpringParams = { k: SHADOW_SPRING_K, d: SHADOW_SPRING_D, epsV: 5e-4, epsVel: 2e-3 };
const INV_SPRING: SpringParams = { k: 320, d: 36, epsV: 1e-3, epsVel: 5e-3 };
const AWAKE_SPRING: SpringParams = { k: 260, d: 32, epsV: 1e-3, epsVel: 5e-3 };

export interface FramePointerState {
  readonly mouseX: number;
  readonly mouseY: number;
  readonly mouseNear: boolean;
  readonly activeIdx: number;
  readonly hoverIdx: number;
  readonly canvasCssW: number;
  readonly canvasCssH: number;
  readonly canvasPxW: number;
}

function clampUnit(x: number): number {
  return Math.max(-1, Math.min(1, x));
}

function computeLight(br: ButtonMetric, ptr: FramePointerState): [number, number, number] {
  if (!ptr.mouseNear) return [BASE_LX, BASE_LY, BASE_LZ];
  const dx = clampUnit((ptr.mouseX - br.pageCx) / 260);
  const dy = clampUnit((ptr.mouseY - br.pageCy) / 260);
  const lx = BASE_LX + dx * LIGHT_FOLLOW * 0.58;
  const ly = BASE_LY + dy * LIGHT_FOLLOW * 0.58;
  const len = Math.hypot(lx, ly, BASE_LZ);
  return [lx / len, ly / len, BASE_LZ / len];
}

function computePoseTargets(
  i: number,
  br: ButtonMetric,
  ptr: FramePointerState,
): { rx: number; ry: number; lift: number } {
  const lift = i === ptr.activeIdx ? 0.16 : 0.0;
  if (!ptr.mouseNear) return { rx: 0, ry: 0, lift };
  const dx = (ptr.mouseX - br.pageCx) / (br.size * 0.65);
  const dy = (ptr.mouseY - br.pageCy) / (br.size * 0.65);
  const cdx = clampUnit(dx);
  const cdy = clampUnit(dy);
  if (i === ptr.hoverIdx) {
    return { rx: -cdy * MAX_TILT_RAD, ry: cdx * MAX_TILT_RAD, lift: 0.72 };
  }
  const dist = Math.hypot(dx, dy);
  if (dist >= 2.6) return { rx: 0, ry: 0, lift };
  const fall = Math.pow(1.0 - dist / 2.6, 2.0) * 0.32;
  return { rx: -cdy * MAX_TILT_RAD * fall, ry: cdx * MAX_TILT_RAD * fall, lift: Math.max(lift, fall * 0.35) };
}

function computeShadowTarget(br: ButtonMetric, ptr: FramePointerState): [number, number] {
  if (!ptr.mouseNear) return [FIX_SH_LX, FIX_SH_LY];
  const dx = clampUnit((ptr.mouseX - br.pageCx) / 260);
  const dy = clampUnit((ptr.mouseY - br.pageCy) / 260);
  return [FIX_SH_LX * 0.45 + dx * LIGHT_FOLLOW * 0.62, FIX_SH_LY * 0.45 + dy * LIGHT_FOLLOW * 0.62];
}

interface PackArgs {
  readonly index: number;
  readonly icon: ToolbarIconMeta;
  readonly spring: IconSpring;
  readonly metric: ButtonMetric;
  readonly out: Float32Array;
}

function packIconInstance(args: PackArgs, ptr: FramePointerState): void {
  const { index, icon, spring: sp, metric: br, out } = args;
  const qSz = br.quadSz * sp.scale.v;
  const qCy = br.cy + sp.yOff.v + sp.press.v * 1.5;
  const nw = qSz / ptr.canvasCssW;
  const [lx, ly, lz] = computeLight(br, ptr);
  const shLen = Math.hypot(sp.shLx.v, sp.shLy.v, BASE_LZ);
  const invClamped = Math.max(0, Math.min(1, sp.inv.v));
  const awakeClamped = Math.max(0, Math.min(1, sp.awake.v));

  out.set(
    [
      (br.cx - qSz * 0.5) / ptr.canvasCssW,
      (qCy - qSz * 0.5) / ptr.canvasCssH,
      nw,
      qSz / ptr.canvasCssH,
      sp.rx.v,
      sp.ry.v,
      sp.lift.v,
      sp.press.v,
      icon.chunkStart,
      icon.chunkCount,
      icon.rEst,
      128.0 / Math.max(1, nw * ptr.canvasPxW),
      lx,
      ly,
      lz,
      PERSP_FACTOR,
      sp.shLx.v / shLen,
      sp.shLy.v / shLen,
      BASE_LZ / shLen,
      index,
      invClamped,
      awakeClamped,
      0,
      0,
    ],
    index * 24,
  );
}

export function stepAndPackIcon(args: PackArgs, ptr: FramePointerState, dt: number): boolean {
  const { index, spring: sp, metric: br } = args;
  const pose = computePoseTargets(index, br, ptr);
  const isHov = index === ptr.hoverIdx;
  const isAct = index === ptr.activeIdx;
  // Lock active icon center to the extruded active tile (-1.5px); inactive & hovered stay grounded in their slot
  const targetYOff = isAct ? -1.5 : 0.0;
  const targetScale = isAct ? 1.03 : isHov ? 1.03 : 0.96;
  const targetAwake = isAct ? 1.0 : isHov ? 0.88 : 0.0;
  const [shTgtX, shTgtY] = computeShadowTarget(br, ptr);

  const activeAxes = [
    stepAxis(sp.rx, pose.rx, ROT_SPRING, dt),
    stepAxis(sp.ry, pose.ry, ROT_SPRING, dt),
    stepAxis(sp.lift, pose.lift, LIFT_SPRING, dt),
    stepAxis(sp.press, sp.pressed ? 1 : 0, PRESS_SPRING, dt),
    stepAxis(sp.yOff, targetYOff, YOFF_SPRING, dt),
    stepAxis(sp.scale, targetScale, SCALE_SPRING, dt),
    stepAxis(sp.shLx, shTgtX, SH_SPRING, dt),
    stepAxis(sp.shLy, shTgtY, SH_SPRING, dt),
    stepAxis(sp.inv, isAct ? 1 : 0, INV_SPRING, dt),
    stepAxis(sp.awake, targetAwake, AWAKE_SPRING, dt),
  ];

  packIconInstance(args, ptr);
  return activeAxes.some(Boolean);
}
