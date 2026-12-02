import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ATLAS_TILE_OFFSCREEN,
  ATLAS_TILE_OVERFLOW,
  collectTranslucentInkOps,
  packStrokeAtlas,
  type TranslucentInkOp,
} from "./ink-atlas.ts";
import { DRAW_OP_INK, DRAW_OP_RECT } from "./types.ts";

function makeTranslucentOp(compIdx: number, rect: readonly [number, number, number, number]): TranslucentInkOp {
  const [minX, minY, maxX, maxY] = rect;
  return { compIdx, start: compIdx * 10, count: 10, opacity: 0.45, minX, minY, maxX, maxY };
}

void describe("packStrokeAtlas (single pre-pass translucent ink atlas)", () => {
  void it("packs 54 overlapping translucent strokes and connectors into one 2048px atlas with disjoint tiles", () => {
    const ops: TranslucentInkOp[] = [];
    for (let i = 0; i < 54; i++) {
      // Heavily overlapping screen rects — atlas must still place every tile disjointly
      ops.push(makeTranslucentOp(i, [100 + i * 2, 100 + i * 2, 220 + i * 2, 180 + i * 2]));
    }
    const res = packStrokeAtlas(ops, { w: 1440, h: 900, dpr: 2 });
    assert.equal(res.hasOverflow, false);
    assert.equal(res.atlasDim, 2048);
    assert.equal(res.tiles.length, 54);

    // Verify zero pairwise overlap between packed atlas tiles
    for (let i = 0; i < res.tiles.length; i++) {
      const a = res.tiles[i];
      assert.ok(a);
      assert.ok(a.atlasX >= 1 && a.atlasY >= 1);
      assert.ok(a.atlasX + a.tileW < res.atlasDim && a.atlasY + a.tileH < res.atlasDim);
      for (let j = i + 1; j < res.tiles.length; j++) {
        const b = res.tiles[j];
        if (!b) throw new Error(`missing tile ${String(j)}`);
        const disjoint: boolean =
          a.atlasX + a.tileW <= b.atlasX ||
          b.atlasX + b.tileW <= a.atlasX ||
          a.atlasY + a.tileH <= b.atlasY ||
          b.atlasY + b.tileH <= a.atlasY;
        assert.equal(disjoint, true);
      }
    }
  });

  void it("marks offscreen translucent ops without wasting atlas space and flags true overflow cleanly", () => {
    const ops = [
      makeTranslucentOp(0, [-200, -200, -10, -10]), // offscreen
      makeTranslucentOp(1, [10, 10, 110, 110]), // 200x200 at 2x dpr
      makeTranslucentOp(2, [0, 0, 1000, 1000]), // 2000x2000 -> exceeds 512px maxDim
    ];
    const res = packStrokeAtlas(ops, { w: 1200, h: 1200, dpr: 2 }, 512);
    assert.equal(res.compToTile[0], ATLAS_TILE_OFFSCREEN);
    assert.equal(res.compToTile[1], 0);
    assert.equal(res.compToTile[2], ATLAS_TILE_OVERFLOW);
    assert.equal(res.hasOverflow, true);
  });

  void it("collects only non-empty translucent DRAW_OP_INK records with sequential compIdx", () => {
    const raw = new Float32Array([
      DRAW_OP_RECT,
      0,
      4,
      1,
      0,
      0,
      0,
      0,
      DRAW_OP_INK,
      0,
      10,
      1.0,
      0,
      0,
      50,
      50, // opaque -> skip
      DRAW_OP_INK,
      10,
      12,
      0.45,
      10,
      20,
      90,
      80, // compIdx 0
      DRAW_OP_INK,
      22,
      0,
      0.45,
      0,
      0,
      50,
      50, // empty -> skip
      DRAW_OP_INK,
      22,
      8,
      0.9,
      100,
      20,
      200,
      80, // compIdx 1 (connector)
    ]);
    const collected = collectTranslucentInkOps(raw);
    assert.equal(collected.length, 2);
    const [first, second] = collected;
    assert.ok(first && second);
    assert.equal(first.compIdx, 0);
    assert.equal(second.compIdx, 1);
    assert.equal(second.start, 22);
  });
});
