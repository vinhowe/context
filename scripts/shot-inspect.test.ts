import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deflateSync } from "node:zlib";
import { decodePng, formatInkReport, inspectPillInk, type ChromeTarget } from "./shot-inspect.ts";

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function makeTestPng(
  width: number,
  height: number,
  draw: (x: number, y: number) => [number, number, number],
): Uint8Array {
  const raw = new Uint8Array((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const [r, g, b] = draw(x, y);
      raw[row + 1 + x * 3] = r;
      raw[row + 2 + x * 3] = g;
      raw[row + 3 + x * 3] = b;
    }
  }
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = 2; // RGB
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", new Uint8Array()),
  ]);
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
