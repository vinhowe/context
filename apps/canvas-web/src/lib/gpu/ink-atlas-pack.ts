import { DRAW_OP_FLOATS, DRAW_OP_INK } from "./types.ts";
import { decodeDrawOp } from "./webgpu-helpers.ts";

const TILE_GUTTER_PX = 1;
const INITIAL_ATLAS_DIM = 2048;
export const MAX_ATLAS_DIM = 4096;
export const ATLAS_TILE_OVERFLOW = -1;
export const ATLAS_TILE_OFFSCREEN = -2;

export interface TranslucentInkOp {
  readonly compIdx: number;
  readonly start: number;
  readonly count: number;
  readonly opacity: number;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

interface PackedAtlasTile {
  readonly tileIdx: number;
  readonly compIdx: number;
  readonly start: number;
  readonly count: number;
  readonly opacity: number;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly atlasX: number;
  readonly atlasY: number;
  readonly tileW: number;
  readonly tileH: number;
}

export interface AtlasPackResult {
  readonly atlasDim: number;
  readonly tiles: readonly PackedAtlasTile[];
  readonly compToTile: readonly number[];
  readonly hasOverflow: boolean;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Collect all translucent `DRAW_OP_INK` ops from `drawOps` with sequential `compIdx`. */
export function collectTranslucentInkOps(ops: Float32Array): TranslucentInkOp[] {
  const out: TranslucentInkOp[] = [];
  let compIdx = 0;
  for (let i = 0; i + DRAW_OP_FLOATS <= ops.length; i += DRAW_OP_FLOATS) {
    const op = decodeDrawOp(ops, i);
    if (op.kind !== DRAW_OP_INK || op.count <= 0 || op.opacity >= 0.999) continue;
    out.push({
      compIdx: compIdx++,
      start: op.start,
      count: op.count,
      opacity: op.opacity,
      minX: op.minX,
      minY: op.minY,
      maxX: op.maxX,
      maxY: op.maxY,
    });
  }
  return out;
}

export interface AtlasPackViewport {
  readonly w: number;
  readonly h: number;
  readonly dpr: number;
  readonly zoom?: number | undefined;
  readonly anchorOffsetRelX?: number | undefined;
  readonly anchorOffsetRelY?: number | undefined;
}

function projectOpScreenBounds(
  op: TranslucentInkOp,
  viewport: AtlasPackViewport,
  proj: { zoom: number; ax: number; ay: number },
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  const minX = clamp(Math.floor((op.minX + proj.ax) * proj.zoom), 0, viewport.w);
  const minY = clamp(Math.floor((op.minY + proj.ay) * proj.zoom), 0, viewport.h);
  const maxX = clamp(Math.ceil((op.maxX + proj.ax) * proj.zoom), minX, viewport.w);
  const maxY = clamp(Math.ceil((op.maxY + proj.ay) * proj.zoom), minY, viewport.h);
  return maxX > minX && maxY > minY ? { minX, minY, maxX, maxY } : null;
}

function resolveAtlasProjection(viewport: AtlasPackViewport): { zoom: number; ax: number; ay: number } {
  return {
    zoom: Math.max(viewport.zoom ?? 1, 1e-4),
    ax: viewport.anchorOffsetRelX ?? 0,
    ay: viewport.anchorOffsetRelY ?? 0,
  };
}

function tryShelfPack(
  ops: readonly TranslucentInkOp[],
  viewport: AtlasPackViewport,
  atlasDim: number,
): AtlasPackResult {
  const tiles: PackedAtlasTile[] = [];
  const compToTile: number[] = new Array<number>(ops.length).fill(ATLAS_TILE_OVERFLOW);
  let cursorX = TILE_GUTTER_PX;
  let cursorY = TILE_GUTTER_PX;
  let shelfH = 0;
  let hasOverflow = false;
  const proj = resolveAtlasProjection(viewport);

  for (const op of ops) {
    const rect = projectOpScreenBounds(op, viewport, proj);
    if (!rect) {
      compToTile[op.compIdx] = ATLAS_TILE_OFFSCREEN;
      continue;
    }
    const { minX, minY, maxX, maxY } = rect;
    const tileW = Math.max(1, Math.ceil((maxX - minX) * viewport.dpr));
    const tileH = Math.max(1, Math.ceil((maxY - minY) * viewport.dpr));
    if (tileW + TILE_GUTTER_PX * 2 > atlasDim || tileH + TILE_GUTTER_PX * 2 > atlasDim) {
      hasOverflow = true;
      continue;
    }
    if (cursorX + tileW + TILE_GUTTER_PX > atlasDim) {
      cursorX = TILE_GUTTER_PX;
      cursorY += shelfH + TILE_GUTTER_PX;
      shelfH = 0;
    }
    if (cursorY + tileH + TILE_GUTTER_PX > atlasDim) {
      hasOverflow = true;
      continue;
    }
    const tileIdx = tiles.length;
    tiles.push({
      tileIdx,
      compIdx: op.compIdx,
      start: op.start,
      count: op.count,
      opacity: op.opacity,
      minX,
      minY,
      maxX,
      maxY,
      atlasX: cursorX,
      atlasY: cursorY,
      tileW,
      tileH,
    });
    compToTile[op.compIdx] = tileIdx;
    cursorX += tileW + TILE_GUTTER_PX;
    if (tileH > shelfH) shelfH = tileH;
  }
  return { atlasDim, tiles, compToTile, hasOverflow };
}

/** Shelf-pack translucent ink ops into a 2048px atlas (growing to `maxDim` if needed). */
export function packStrokeAtlas(
  ops: readonly TranslucentInkOp[],
  viewport: AtlasPackViewport,
  maxDim = MAX_ATLAS_DIM,
): AtlasPackResult {
  const initialDim = Math.min(INITIAL_ATLAS_DIM, maxDim);
  const first = tryShelfPack(ops, viewport, initialDim);
  if (!first.hasOverflow || maxDim <= initialDim) return first;
  return tryShelfPack(ops, viewport, maxDim);
}
