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

const CANONICAL_STROKE = 2;
const OPTICAL_BASE_PX = 16;
const OPTICAL_MIN_PX = 8;
const OPTICAL_EXPONENT = 0.42;

const TAILWIND_SIZE_RE = /(?:^|\s)(?:size|w|h)-(?:(\d+(?:\.\d+)?)|\[(\d+(?:\.\d+)?)px\])(?=\s|$)/;

/**
 * Resolves an `<Icon>`'s rendered CSS pixel size from its `size` prop or Tailwind utility class
 * (`size-3` -> 12, `size-2.5` -> 10, `size-[13px]` -> 13) for automatic optical stroke scaling.
 */
export function resolveIconPx(size: number | string | undefined, className: string | undefined): number | null {
  if (typeof size === "number" && Number.isFinite(size) && size > 0) return size;
  if (typeof size === "string") {
    const trimmed = size.trim();
    const numeric = /^(\d+(?:\.\d+)?)(?:px)?$/.exec(trimmed);
    if (numeric?.[1]) {
      const parsed = Number(numeric[1]);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  if (className) {
    const match = TAILWIND_SIZE_RE.exec(className);
    if (match?.[1]) {
      const units = Number(match[1]);
      if (Number.isFinite(units) && units > 0) return units * 4;
    }
    if (match?.[2]) {
      const px = Number(match[2]);
      if (Number.isFinite(px) && px > 0) return px;
    }
  }
  return null;
}

/**
 * Optical stroke weight on a 24px grid: canonical `2` at 16px and up, smoothly compensated
 * below 16px (`2 * (16 / px)^0.42`) so small 10–14px icons keep crisp, consistent stroke weight
 * without per-call-site magic numbers.
 */
export function opticalStrokeWidth(px: number | null): number {
  if (px === null || px >= OPTICAL_BASE_PX) return CANONICAL_STROKE;
  const clamped = Math.max(OPTICAL_MIN_PX, px);
  return Math.round(CANONICAL_STROKE * Math.pow(OPTICAL_BASE_PX / clamped, OPTICAL_EXPONENT) * 100) / 100;
}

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
