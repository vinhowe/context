import type { IconDef, IconTier } from "./types.ts";

/**
 * Approved 2.5D studio gradient settings (Opacity Floor = 0.38, T1 Gradient = 100%)
 * with a Lambertian ease-out mid-stop at 45% so the lit upper-left face stays bright
 * while preserving the full sculptural shadow roll-off into the bottom-right corner.
 */
export const TIER_STOPS: Readonly<Record<IconTier, readonly [top: number, mid: number, bottom: number]>> = {
  1: [1, 0.86, 0.38],
  2: [0.71, 0.62, 0.38],
  3: [0.51, 0.44, 0.28],
};

/** Exact piecewise-linear integral of each tier's [0 -> 0.45 -> 1] opacity curve. */
const TIER_MEAN: Readonly<Record<IconTier, number>> = {
  1: 0.76,
  2: 0.574,
  3: 0.412,
};

const RIBBON_FLOOR = 0.38;
const RIBBON_EASE_EXPONENT = 1.45;
const DOT_WEIGHT = 0.25;
const TARGET_MEAN_SCALE = 0.97;
const MAX_ICON_GAIN = 1.5;

/** Remap authored ribbon opacity [0.22..1] onto [RIBBON_FLOOR..1] with Lambertian ease-out. */
export function mapRibbonOpacity(orig: number): number {
  const u = Math.max(0, Math.min(1, (orig - 0.22) / 0.78));
  const curved = 1 - Math.pow(1 - u, RIBBON_EASE_EXPONENT);
  return Math.round((RIBBON_FLOOR + (1 - RIBBON_FLOOR) * curved) * 100) / 100;
}

/**
 * Compute per-icon inverse-opacity contrast gain so the icon's average rendered
 * contrast matches the caller's requested `currentColor` (and 3-tier icons match
 * 1-tier icons in visual weight).
 */
export function computeIconGain(def: IconDef): number {
  let sum = 0;
  let weight = 0;

  if (def.ribbons) {
    for (const span of def.ribbons) {
      sum += (mapRibbonOpacity(span[5]) + mapRibbonOpacity(span[6])) / 2;
      weight += 1;
    }
  } else {
    for (const stroke of def.strokes ?? []) {
      sum += TIER_MEAN[stroke[1]];
      weight += 1;
    }
    for (const dot of def.dots ?? []) {
      sum += TIER_MEAN[dot[3]] * DOT_WEIGHT;
      weight += DOT_WEIGHT;
    }
  }

  const mean = weight > 0 ? sum / weight : TIER_MEAN[1];
  const raw = Math.round((TARGET_MEAN_SCALE / mean) * 100) / 100;
  return Math.min(MAX_ICON_GAIN, Math.max(1, raw));
}
