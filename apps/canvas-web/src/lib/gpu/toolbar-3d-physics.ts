import { toolbar3dStepAndPack } from "$canvas-wasm";
import type { ToolbarIconMeta } from "#lib/gpu/toolbar-3d-curves";
import type { ButtonMetric, IconSpring, SpringAxis } from "#lib/gpu/toolbar-3d-types";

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

interface PackArgs {
  readonly index: number;
  readonly icon: ToolbarIconMeta;
  readonly spring: IconSpring;
  readonly metric: ButtonMetric;
  readonly out: Float32Array;
}

const SPRING_SCRATCH = new Float32Array(21);
const SLOT_SCRATCH = new Float32Array(10);
const PTR_SCRATCH = new Float32Array(9);
const OUT_SCRATCH = new Float32Array(24);

function writeSpringToScratch(sp: IconSpring): void {
  SPRING_SCRATCH[0] = sp.rx.v;
  SPRING_SCRATCH[1] = sp.rx.vel;
  SPRING_SCRATCH[2] = sp.ry.v;
  SPRING_SCRATCH[3] = sp.ry.vel;
  SPRING_SCRATCH[4] = sp.lift.v;
  SPRING_SCRATCH[5] = sp.lift.vel;
  SPRING_SCRATCH[6] = sp.press.v;
  SPRING_SCRATCH[7] = sp.press.vel;
  SPRING_SCRATCH[8] = sp.yOff.v;
  SPRING_SCRATCH[9] = sp.yOff.vel;
  SPRING_SCRATCH[10] = sp.scale.v;
  SPRING_SCRATCH[11] = sp.scale.vel;
  SPRING_SCRATCH[12] = sp.shLx.v;
  SPRING_SCRATCH[13] = sp.shLx.vel;
  SPRING_SCRATCH[14] = sp.shLy.v;
  SPRING_SCRATCH[15] = sp.shLy.vel;
  SPRING_SCRATCH[16] = sp.inv.v;
  SPRING_SCRATCH[17] = sp.inv.vel;
  SPRING_SCRATCH[18] = sp.awake.v;
  SPRING_SCRATCH[19] = sp.awake.vel;
  SPRING_SCRATCH[20] = sp.pressed ? 1.0 : 0.0;
}

function readAxis(axis: SpringAxis, idx: number): void {
  axis.v = SPRING_SCRATCH[idx] ?? 0;
  axis.vel = SPRING_SCRATCH[idx + 1] ?? 0;
}

function readScratchToSpring(sp: IconSpring): void {
  readAxis(sp.rx, 0);
  readAxis(sp.ry, 2);
  readAxis(sp.lift, 4);
  readAxis(sp.press, 6);
  readAxis(sp.yOff, 8);
  readAxis(sp.scale, 10);
  readAxis(sp.shLx, 12);
  readAxis(sp.shLy, 14);
  readAxis(sp.inv, 16);
  readAxis(sp.awake, 18);
}

/** Zero-allocation adapter delegating 3D toolbar spring physics & instance packing to Rust `canvas-client`. */
export function stepAndPackIcon(args: PackArgs, ptr: FramePointerState, dt: number): boolean {
  const { index, icon, spring: sp, metric: br, out } = args;
  writeSpringToScratch(sp);
  SLOT_SCRATCH[0] = index;
  SLOT_SCRATCH[1] = br.cx;
  SLOT_SCRATCH[2] = br.cy;
  SLOT_SCRATCH[3] = br.quadSz;
  SLOT_SCRATCH[4] = br.pageCx;
  SLOT_SCRATCH[5] = br.pageCy;
  SLOT_SCRATCH[6] = br.size;
  SLOT_SCRATCH[7] = icon.chunkStart;
  SLOT_SCRATCH[8] = icon.chunkCount;
  SLOT_SCRATCH[9] = icon.rEst;

  PTR_SCRATCH[0] = ptr.mouseX;
  PTR_SCRATCH[1] = ptr.mouseY;
  PTR_SCRATCH[2] = ptr.mouseNear ? 1.0 : 0.0;
  PTR_SCRATCH[3] = ptr.activeIdx;
  PTR_SCRATCH[4] = ptr.hoverIdx;
  PTR_SCRATCH[5] = ptr.canvasCssW;
  PTR_SCRATCH[6] = ptr.canvasCssH;
  PTR_SCRATCH[7] = ptr.canvasPxW;
  PTR_SCRATCH[8] = 0.0;

  const moving = toolbar3dStepAndPack(SPRING_SCRATCH, SLOT_SCRATCH, PTR_SCRATCH, dt, OUT_SCRATCH);
  readScratchToSpring(sp);
  out.set(OUT_SCRATCH, index * 24);
  return moving;
}
