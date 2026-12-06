import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PNG } from "pngjs";
import { decodePng, formatInkReport, inspectPillInk, type ChromeTarget } from "./shot-inspect.ts";

function makeTestPng(
  width: number,
  height: number,
  draw: (x: number, y: number) => [number, number, number],
): Uint8Array {
  const png = new PNG({ width, height, colorType: 2 });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = draw(x, y);
      const off = (y * width + x) * 4;
      png.data[off] = r;
      png.data[off + 1] = g;
      png.data[off + 2] = b;
      png.data[off + 3] = 255;
    }
  }
  return PNG.sync.write(png, { colorType: 2 });
}

const PILL: ChromeTarget = {
  label: "Board",
  x: 10,
  y: 10,
  width: 120,
  height: 36,
  cornerShape: "superellipse(1.7)",
  borderRadius: "18px",
};

type Box = readonly [number, number, number, number];

function drawPill(rects: readonly Box[]): Uint8Array {
  const pill: Box = [10, 10, 130, 46];
  const inside = (x: number, y: number, [x0, y0, x1, y1]: Box): boolean => x >= x0 && x < x1 && y >= y0 && y < y1;
  return makeTestPng(160, 60, (x, y) => {
    if (!inside(x, y, pill)) return [245, 245, 245];
    return rects.some((r) => inside(x, y, r)) ? [25, 25, 25] : [255, 255, 255];
  });
}

void describe("shot-inspect", () => {
  void it("decodes RGB PNG and passes a balanced pill with zero warnings", () => {
    const bytes = drawPill([
      [22, 22, 34, 34],
      [44, 22, 84, 34],
      [94, 22, 118, 34],
    ]);
    const report = inspectPillInk(decodePng(bytes), PILL, 1);
    assert.ok(report);
    assert.equal(report.clusters, 3);
    assert.equal(report.leftInk, 12);
    assert.equal(report.rightInk, 12);
    assert.equal(report.maxGap, 10);
    assert.deepEqual(report.warnings, []);
    assert.match(formatInkReport([report]), /Board.*L=12\.0 R=12\.0.*ok/);
  });

  void it("flags edge asymmetry, vertical drift, and Gestalt internal craters", () => {
    // Shifted right (left=20, right=8), shifted up (top=8, bottom=16), and a 32px internal crater.
    const bytes = drawPill([
      [30, 18, 42, 30],
      [74, 18, 92, 30],
      [102, 18, 122, 30],
    ]);
    const report = inspectPillInk(decodePng(bytes), PILL, 1);
    assert.ok(report);
    assert.ok(report.warnings.some((w) => w.startsWith("edgeΔ=")));
    assert.ok(report.warnings.some((w) => w.startsWith("vertΔ=")));
    assert.ok(report.warnings.some((w) => w.startsWith("crater=")));
  });
});
