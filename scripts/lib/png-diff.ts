import { PNG } from "pngjs";

export interface DecodedPng {
  width: number;
  height: number;
  rgba: Uint8Array;
}

export interface PixelDiffMetrics {
  width: number;
  height: number;
  meanAbsDiff: number;
  withinTolerancePct: number;
  nonBgA: number;
  nonBgB: number;
  nonBgOverlapPct: number;
}

/** Decode a PNG buffer into raw RGBA8 bytes. */
export function decodePngRgba(bytes: Uint8Array): DecodedPng {
  const { width, height, data } = PNG.sync.read(Buffer.from(bytes));
  return { width, height, rgba: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
}

function rgbAt(rgba: Uint8Array, off: number): [number, number, number] {
  return [rgba[off] ?? 0, rgba[off + 1] ?? 0, rgba[off + 2] ?? 0];
}

function isForeground(rgb: [number, number, number], bg: [number, number, number]): boolean {
  return Math.abs(rgb[0] - bg[0]) + Math.abs(rgb[1] - bg[1]) + Math.abs(rgb[2] - bg[2]) > 18;
}

/** Compute perceptual pixel-diff metrics between two same-sized RGBA8 PNG images. */
export function comparePngRgba(a: DecodedPng, b: DecodedPng, tolerance = 24): PixelDiffMetrics {
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error(`PNG dimension mismatch: ${a.width}x${a.height} vs ${b.width}x${b.height}`);
  }
  const pixels = a.width * a.height;
  const bgA = rgbAt(a.rgba, 0);
  const bgB = rgbAt(b.rgba, 0);
  let sumAbs = 0;
  let within = 0;
  let nonBgA = 0;
  let nonBgB = 0;
  let bothNonBg = 0;

  for (let i = 0; i < pixels; i++) {
    const pa = rgbAt(a.rgba, i * 4);
    const pb = rgbAt(b.rgba, i * 4);
    const dr = Math.abs(pa[0] - pb[0]);
    const dg = Math.abs(pa[1] - pb[1]);
    const db = Math.abs(pa[2] - pb[2]);
    sumAbs += (dr + dg + db) / 3;
    if (Math.max(dr, dg, db) <= tolerance) within += 1;
    const fgA = isForeground(pa, bgA);
    const fgB = isForeground(pb, bgB);
    if (fgA) nonBgA += 1;
    if (fgB) nonBgB += 1;
    if (fgA && fgB) bothNonBg += 1;
  }

  const denom = Math.max(1, Math.min(nonBgA, nonBgB));
  return {
    width: a.width,
    height: a.height,
    meanAbsDiff: Number((sumAbs / Math.max(1, pixels)).toFixed(3)),
    withinTolerancePct: Number(((within / Math.max(1, pixels)) * 100).toFixed(2)),
    nonBgA,
    nonBgB,
    nonBgOverlapPct: Number(((bothNonBg / denom) * 100).toFixed(2)),
  };
}
