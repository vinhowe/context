import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  evalContinuousSquircleSdf,
  SD_ROUND_BOX_WGSL,
  SQUIRCLE_EXPONENT,
  SQUIRCLE_LEAD_SCALE,
} from "./squircle-wgsl.ts";

void describe("continuous Apple-matched canvas squircle SDF", () => {
  void it("matches Apple .continuous diagonal inset (~0.288r) with C2 shoulder continuity", () => {
    const bx = 150;
    const by = 75;
    const r = 12;
    // Diagonal point where (u/L)^p + (v/L)^p = 1 at u = v = L * 2^(-1/p)
    const lead = r * SQUIRCLE_LEAD_SCALE;
    const inset = lead * (1 - 2 ** (-1 / SQUIRCLE_EXPONENT));
    assert.ok(Math.abs(inset / r - 0.2882) < 0.001, `expected ~0.2882r inset, got ${inset / r}`);
    const dDiag = evalContinuousSquircleSdf([bx - inset, by - inset], [bx, by], r);
    assert.ok(Math.abs(dDiag) < 1e-5, `expected zero SDF on 45° squircle corner, got ${dDiag}`);

    // Straight edges are exact Euclidean distance
    assert.ok(Math.abs(evalContinuousSquircleSdf([0, by], [bx, by], r)) < 1e-6);
    assert.ok(Math.abs(evalContinuousSquircleSdf([bx, 0], [bx, by], r)) < 1e-6);
    assert.ok(Math.abs(evalContinuousSquircleSdf([0, by + 3], [bx, by], r) - 3) < 1e-6);

    // Shoulder transition at x = bx - lead, y = by is continuous (0 on both sides)
    assert.ok(Math.abs(evalContinuousSquircleSdf([bx - lead - 1e-4, by], [bx, by], r)) < 1e-4);
    assert.ok(Math.abs(evalContinuousSquircleSdf([bx - lead + 1e-4, by], [bx, by], r)) < 1e-4);
  });

  void it("preserves exact circular geometry for pills and circles when r == min(b.x, b.y)", () => {
    // Circle of radius 10
    const r = 10;
    const dDiag = evalContinuousSquircleSdf([r / Math.SQRT2, r / Math.SQRT2], [r, r], r);
    assert.ok(Math.abs(dDiag) < 1e-5, `circle 45° point must have 0 SDF, got ${dDiag}`);
    const dOutside = evalContinuousSquircleSdf([(r + 2) / Math.SQRT2, (r + 2) / Math.SQRT2], [r, r], r);
    assert.ok(Math.abs(dOutside - 2) < 1e-4, `circle exterior distance must be exact Euclidean 2, got ${dOutside}`);

    // Pill 80x24 (half 40x12, r = 12)
    const dPill = evalContinuousSquircleSdf([40 - 12 + 12 / Math.SQRT2, 12 / Math.SQRT2], [40, 12], 12);
    assert.ok(Math.abs(dPill) < 1e-5, `pill end-cap must stay exact circle, got ${dPill}`);
  });

  void it("maintains near-unit Euclidean gradient at 45° corners for uniform 1px strokes", () => {
    const bx = 150;
    const by = 75;
    const r = 12;
    const lead = r * 1.5;
    const inset = lead * (1 - 2 ** (-1 / SQUIRCLE_EXPONENT));
    const x0 = bx - inset;
    const y0 = by - inset;
    const step = 1.0 / Math.SQRT2;
    // Stepping 1px inward along the corner normal should decrease SDF by ~1.0px
    const dIn = evalContinuousSquircleSdf([x0 - step, y0 - step], [bx, by], r);
    assert.ok(Math.abs(dIn + 1.0) < 0.03, `1px inward normal step should read ~-1.0, got ${dIn}`);
  });

  void it("keeps WebGPU WGSL, iPad Metal, and Rust dashed-frame constants in parity", () => {
    const metalShapes = readFileSync(
      new URL("../../../../../apps/canvas-ipad/Sources/Shaders.metal", import.meta.url),
      "utf8",
    );
    const metalImages = readFileSync(
      new URL("../../../../../apps/canvas-ipad/Sources/ImageShaders.metal", import.meta.url),
      "utf8",
    );
    const rustHeader = readFileSync(
      new URL("../../../../../crates/canvas-engine/src/pack_viewport/widget_header.rs", import.meta.url),
      "utf8",
    );
    assert.ok(SD_ROUND_BOX_WGSL.includes("3.2490096"));
    assert.ok(metalShapes.includes("3.2490096f"), "iPad Shaders.metal must match WGSL squircle exponent");
    assert.ok(metalImages.includes("3.2490096f"), "iPad ImageShaders.metal must match WGSL squircle exponent");
    assert.ok(rustHeader.includes("3.249_009_6"), "Rust widget_header.rs dashed frame must match squircle exponent");
  });
});
