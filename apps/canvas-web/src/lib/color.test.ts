import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { adaptOklchForTheme, oklchToLinearRgba } from "./color.ts";

function linearSrgbToP3(r: number, g: number, b: number): [number, number, number] {
  return [
    0.82246197 * r + 0.17753803 * g,
    0.0331942 * r + 0.9668058 * g,
    0.01708263 * r + 0.07239744 * g + 0.91051993 * b,
  ];
}

function assertClose(actual: number, expected: number, eps = 1e-4): void {
  assert.ok(Math.abs(actual - expected) <= eps, `expected ${actual} ≈ ${expected} (±${eps})`);
}

void describe("adaptOklchForTheme", () => {
  void it("is an exact involution inverting black and white while fixing L=0.62", () => {
    const black = { l: 0, c: 0, h: 0, a: 1 };
    const white = { l: 1, c: 0, h: 0, a: 1 };
    assertClose(adaptOklchForTheme(black, false).l, 0, 1e-6);
    assertClose(adaptOklchForTheme(black, true).l, 1, 1e-5);
    assertClose(adaptOklchForTheme(white, true).l, 0, 1e-5);

    const cobalt = { l: 0.62, c: 0.19, h: 255, a: 1 };
    assertClose(adaptOklchForTheme(cobalt, true).l, 0.62, 1e-5);

    const nearBlack = { l: 0.145, c: 0, h: 0, a: 1 };
    const darkFg = adaptOklchForTheme(nearBlack, true);
    assert.ok(darkFg.l > 0.92 && darkFg.l < 0.96);

    for (let i = 0; i <= 20; i++) {
      const orig = { l: i / 20, c: 0.14, h: 210, a: 0.85 };
      const roundtrip = adaptOklchForTheme(adaptOklchForTheme(orig, true), true);
      assertClose(roundtrip.l, orig.l, 1e-5);
      assertClose(roundtrip.c, orig.c, 1e-6);
      assertClose(roundtrip.h, orig.h, 1e-6);
      assertClose(roundtrip.a, orig.a, 1e-6);
    }
  });
});

void describe("oklchToLinearRgba", () => {
  void it("constrains all high-chroma OKLCH colors strictly inside Display P3 [0, 1] without HDR overshoot", () => {
    for (let li = 0; li <= 10; li++) {
      const l = li / 10;
      for (let hi = 0; hi < 24; hi++) {
        const rgba = oklchToLinearRgba({ l, c: 0.45, h: hi * 15, a: 1 });
        const [pr, pg, pb] = linearSrgbToP3(rgba.r, rgba.g, rgba.b);
        assert.ok(pr >= -1e-4 && pr <= 1 + 1e-4, `P3 R out of range: ${pr}`);
        assert.ok(pg >= -1e-4 && pg <= 1 + 1e-4, `P3 G out of range: ${pg}`);
        assert.ok(pb >= -1e-4 && pb <= 1 + 1e-4, `P3 B out of range: ${pb}`);
      }
    }

    // Vivid P3 green extends outside sRGB while remaining strictly inside Display P3 [0, 1].
    const p3Green = oklchToLinearRgba({ l: 0.85, c: 0.35, h: 145, a: 1 });
    assert.ok(p3Green.r < 0, `expected negative extended sRGB R for P3 green, got ${p3Green.r}`);
    const [pr, pg, pb] = linearSrgbToP3(p3Green.r, p3Green.g, p3Green.b);
    assert.ok(pr >= -1e-4 && pg <= 1 + 1e-4 && pb >= -1e-4);
  });
});
