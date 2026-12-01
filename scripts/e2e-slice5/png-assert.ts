import { readFileSync } from "node:fs";
import { type InspectRect } from "../e2e/inspect.ts";
import { assertOk } from "../e2e/types.ts";
import { type DecodedPng, decodePngRgba } from "../lib/png-diff.ts";

export type { DecodedPng };

export interface RegionStats {
  total: number;
  nonBgCount: number;
  nonBgRatio: number;
  meanLuma: number;
  minLuma: number;
  maxLuma: number;
  bgR: number;
  bgG: number;
  bgB: number;
}

export function decodePngFile(filePath: string): DecodedPng {
  return decodePngRgba(readFileSync(filePath));
}

function clampRect(png: DecodedPng, rect: InspectRect, scale = 1): { x0: number; y0: number; x1: number; y1: number } {
  const x0 = Math.max(0, Math.floor(rect.left * scale));
  const y0 = Math.max(0, Math.floor(rect.top * scale));
  const x1 = Math.min(png.width, Math.ceil((rect.left + rect.width) * scale));
  const y1 = Math.min(png.height, Math.ceil((rect.top + rect.height) * scale));
  return { x0, y0, x1, y1 };
}

function pixelAt(png: DecodedPng, x: number, y: number): [number, number, number] {
  const idx = (y * png.width + x) * 4;
  return [png.rgba[idx] ?? 0, png.rgba[idx + 1] ?? 0, png.rgba[idx + 2] ?? 0];
}

export function sampleRegionStats(png: DecodedPng, rect: InspectRect, scale = 1): RegionStats {
  const { x0, y0, x1, y1 } = clampRect(png, rect, scale);
  assertOk(x1 > x0 && y1 > y0, `Empty pixel sample rect (${x0},${y0})-(${x1},${y1})`);
  const [bgR, bgG, bgB] = pixelAt(png, x0, y0);
  let nonBgCount = 0;
  let sumLuma = 0;
  let minLuma = 255;
  let maxLuma = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const [r, g, b] = pixelAt(png, x, y);
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      sumLuma += luma;
      if (luma < minLuma) minLuma = luma;
      if (luma > maxLuma) maxLuma = luma;
      const dist = Math.abs(r - bgR) + Math.abs(g - bgG) + Math.abs(b - bgB);
      if (dist > 24) nonBgCount += 1;
    }
  }
  const total = (x1 - x0) * (y1 - y0);
  return {
    total,
    nonBgCount,
    nonBgRatio: nonBgCount / total,
    meanLuma: sumLuma / total,
    minLuma,
    maxLuma,
    bgR,
    bgG,
    bgB,
  };
}

export function assertRegionHasInk(png: DecodedPng, rect: InspectRect, label: string, scale = 1): RegionStats {
  const stats = sampleRegionStats(png, rect, scale);
  assertOk(stats.nonBgCount > 4, `${label}: expected rendered ink/pixels inside rect, got ${stats.nonBgCount}`);
  return stats;
}

function countDiffFromRgb(
  png: DecodedPng,
  rect: InspectRect,
  refRgb: readonly [number, number, number],
  scale = 1,
): { total: number; nonRefCount: number; ratio: number } {
  const { x0, y0, x1, y1 } = clampRect(png, rect, scale);
  assertOk(x1 > x0 && y1 > y0, `Empty pixel sample rect (${x0},${y0})-(${x1},${y1})`);
  let nonRefCount = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const [r, g, b] = pixelAt(png, x, y);
      const dist = Math.abs(r - refRgb[0]) + Math.abs(g - refRgb[1]) + Math.abs(b - refRgb[2]);
      if (dist > 24) nonRefCount += 1;
    }
  }
  const total = (x1 - x0) * (y1 - y0);
  return { total, nonRefCount, ratio: nonRefCount / total };
}

export function assertGlyphHoleWinding(opts: {
  png: DecodedPng;
  ringRect: InspectRect;
  holeRect: InspectRect;
  label: string;
  scale?: number;
}): void {
  const scale = opts.scale ?? 1;
  const ring = sampleRegionStats(opts.png, opts.ringRect, scale);
  assertOk(
    ring.nonBgRatio > 0.1,
    `${opts.label}: expected glyph ring ink ratio > 0.1, got ${ring.nonBgRatio.toFixed(3)}`,
  );
  const hole = countDiffFromRgb(opts.png, opts.holeRect, [ring.bgR, ring.bgG, ring.bgB], scale);
  assertOk(hole.ratio < 0.15, `${opts.label}: glyph hole filled (ink ratio ${hole.ratio.toFixed(3)})`);
  assertOk(ring.nonBgRatio > hole.ratio, `${opts.label}: glyph winding inverted or hole filled`);
}

export function assertThemeContrastShift(opts: {
  lightPng: DecodedPng;
  darkPng: DecodedPng;
  rect: InspectRect;
  label: string;
}): void {
  const light = sampleRegionStats(opts.lightPng, opts.rect);
  const dark = sampleRegionStats(opts.darkPng, opts.rect);
  assertOk(light.meanLuma > dark.meanLuma + 40, `${opts.label}: expected light theme brighter than dark theme`);
  assertOk(light.nonBgCount > 4 && dark.nonBgCount > 4, `${opts.label}: text vanished in one theme`);
}

export function assertZOrderColorDominant(opts: {
  png: DecodedPng;
  rect: InspectRect;
  targetRgb: readonly [number, number, number];
  tolerance: number;
  label: string;
  minRatio?: number;
}): void {
  const { x0, y0, x1, y1 } = clampRect(opts.png, opts.rect, 1);
  const total = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  assertOk(total > 0, `${opts.label}: empty z-order sample rect`);
  let matches = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const [r, g, b] = pixelAt(opts.png, x, y);
      const diff = Math.abs(r - opts.targetRgb[0]) + Math.abs(g - opts.targetRgb[1]) + Math.abs(b - opts.targetRgb[2]);
      if (diff <= opts.tolerance) matches += 1;
    }
  }
  const minRatio = opts.minRatio ?? 0.2;
  assertOk(
    matches / total >= minRatio,
    `${opts.label}: expected >= ${minRatio * 100}% color pixels, found ${matches}/${total}`,
  );
}

export function assertInkOverBackground(opts: {
  png: DecodedPng;
  rect: InspectRect;
  bgRgb: readonly [number, number, number];
  tolerance: number;
  label: string;
}): void {
  const { x0, y0, x1, y1 } = clampRect(opts.png, opts.rect, 1);
  const total = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  assertOk(total > 0, `${opts.label}: empty ink-over-background rect`);
  let bgMatches = 0;
  let inkPixels = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const [r, g, b] = pixelAt(opts.png, x, y);
      const diff = Math.abs(r - opts.bgRgb[0]) + Math.abs(g - opts.bgRgb[1]) + Math.abs(b - opts.bgRgb[2]);
      if (diff <= opts.tolerance) bgMatches += 1;
      else if (diff > opts.tolerance + 20) inkPixels += 1;
    }
  }
  assertOk(
    bgMatches > total * 0.2 && inkPixels > 8,
    `${opts.label}: expected ink (${inkPixels}) over bg (${bgMatches}/${total})`,
  );
}

export function computeRegionSharpness(png: DecodedPng, rect: InspectRect, scale = 1): number {
  const { x0, y0, x1, y1 } = clampRect(png, rect, scale);
  let gradSum = 0;
  let count = 0;
  for (let y = y0; y < y1 - 1; y++) {
    for (let x = x0; x < x1 - 1; x++) {
      const [r0, g0, b0] = pixelAt(png, x, y);
      const [rx, gx, bx] = pixelAt(png, x + 1, y);
      const [ry, gy, by] = pixelAt(png, x, y + 1);
      gradSum += Math.abs(rx - r0) + Math.abs(gx - g0) + Math.abs(bx - b0);
      gradSum += Math.abs(ry - r0) + Math.abs(gy - g0) + Math.abs(by - b0);
      count += 1;
    }
  }
  return count > 0 ? gradSum / count : 0;
}
