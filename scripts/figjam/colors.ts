import type { FigJamColor, FigJamPaint, OklchColor } from "./types.ts";

/** Curated OKLCH card fill presets mirroring `crates/canvas-engine/src/card_palette.rs`. */
const CHROMATIC_PRESETS: readonly OklchColor[] = [
  { l: 0.94, c: 0.095, h: 92.0, a: 1.0 },
  { l: 0.91, c: 0.095, h: 62.0, a: 1.0 },
  { l: 0.89, c: 0.088, h: 28.0, a: 1.0 },
  { l: 0.9, c: 0.082, h: 344.0, a: 1.0 },
  { l: 0.89, c: 0.082, h: 302.0, a: 1.0 },
  { l: 0.9, c: 0.075, h: 232.0, a: 1.0 },
  { l: 0.91, c: 0.082, h: 152.0, a: 1.0 },
];

const SLATE_PRESET: OklchColor = { l: 0.9, c: 0.018, h: 255.0, a: 1.0 };
export const TRANSPARENT_FILL: OklchColor = { l: 0, c: 0, h: 0, a: 0 };
const DEFAULT_CARD_FILL: OklchColor = { l: 0.98, c: 0, h: 0, a: 1 };
const DEFAULT_SECTION_FILL: OklchColor = { l: 0.62, c: 0, h: 0, a: 0.14 };
export const DEFAULT_INK_COLOR: OklchColor = { l: 0.54, c: 0, h: 0, a: 1 };

function srgbToLinear(u: number): number {
  const c = Math.max(0, Math.min(1, u));
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** Convert sRGB (`0..1`) into perceptual OKLCH. */
export function srgbToOklch(color: FigJamColor, opacityOverride?: number): OklchColor {
  const r = srgbToLinear(color.r);
  const g = srgbToLinear(color.g);
  const b = srgbToLinear(color.b);

  const lmsL = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const lmsM = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const lmsS = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  const L = 0.2104542553 * lmsL + 0.793617785 * lmsM - 0.0040720468 * lmsS;
  const a = 1.9779984951 * lmsL - 2.428592205 * lmsM + 0.4505937099 * lmsS;
  const bOk = 0.0259040371 * lmsL + 0.7827717662 * lmsM - 0.808675766 * lmsS;

  const C = Math.hypot(a, bOk);
  const H = C < 1e-4 ? 0 : ((Math.atan2(bOk, a) * 180) / Math.PI + 360) % 360;
  const alpha = Math.max(0, Math.min(1, opacityOverride ?? color.a ?? 1));
  return {
    l: Math.max(0, Math.min(1, L)),
    c: Math.max(0, Math.min(0.4, C)),
    h: H,
    a: alpha,
  };
}

/** Pick the first visible solid paint from a FigJam fills/strokes array. */
export function firstVisibleSolid(paints?: FigJamPaint[]): { color: FigJamColor; opacity: number } | null {
  if (!paints) return null;
  for (const p of paints) {
    if (p.visible === false || p.type !== "SOLID" || !p.color) continue;
    const opacity = (p.opacity ?? 1) * (p.color.a ?? 1);
    if (opacity > 0.01) return { color: p.color, opacity };
  }
  return null;
}

function oklchDistSq(a: OklchColor, b: OklchColor): number {
  const ra = (a.h * Math.PI) / 180;
  const rb = (b.h * Math.PI) / 180;
  const da = a.c * Math.cos(ra) - b.c * Math.cos(rb);
  const db = a.c * Math.sin(ra) - b.c * Math.sin(rb);
  return (a.l - b.l) ** 2 * 0.25 + da * da + db * db;
}

/** Snap an arbitrary FigJam sticky/shape fill to the nearest curated dark-mode-adapted palette preset. */
export function snapToCardFillPreset(paints?: FigJamPaint[]): OklchColor {
  const solid = firstVisibleSolid(paints);
  if (!solid) return TRANSPARENT_FILL;
  const target = srgbToOklch(solid.color, 1.0);
  if (target.c < 0.022) return target.l > 0.94 ? DEFAULT_CARD_FILL : SLATE_PRESET;

  const norm: OklchColor = { l: 0.9, c: Math.min(0.11, target.c), h: target.h, a: 1 };
  let best = DEFAULT_CARD_FILL;
  let bestDist = Infinity;
  for (const preset of CHROMATIC_PRESETS) {
    const dist = oklchDistSq(norm, preset);
    if (dist < bestDist) {
      bestDist = dist;
      best = preset;
    }
  }
  return best;
}

/** Convert a FigJam section tint into our translucent FigJam section fill (`alpha 0.16`). */
export function convertSectionFill(paints?: FigJamPaint[]): OklchColor {
  const solid = firstVisibleSolid(paints);
  if (!solid) return DEFAULT_SECTION_FILL;
  const o = srgbToOklch(solid.color, 0.16);
  if (o.c < 0.02) return DEFAULT_SECTION_FILL;
  return { l: Math.max(0.45, Math.min(0.75, o.l)), c: Math.min(0.16, o.c), h: o.h, a: 0.16 };
}

/** Check whether an OKLCH color is FigJam's default neutral-dark ink/text (`#1E1E1E` / `#000000`). */
export function isNeutralDark(color: OklchColor): boolean {
  return color.c < 0.035 && color.l < 0.35;
}

/** Lift neutral-dark FigJam ink/strokes to dual-theme Neutral Graphite (`L = 0.56`) for dark & light readability. */
export function adaptInkColor(color: FigJamColor, alpha: number): OklchColor {
  const o = srgbToOklch(color, alpha);
  return isNeutralDark(o) ? { l: 0.56, c: 0, h: 0, a: o.a } : o;
}

/** Check whether a FigJam image node has a white photo border stroke (`MediaFrame::Photo`). */
export function hasWhitePhotoBorder(strokes?: FigJamPaint[], strokeWeight?: number): boolean {
  if (!strokeWeight || strokeWeight < 1.5) return false;
  const solid = firstVisibleSolid(strokes);
  if (!solid) return false;
  const o = srgbToOklch(solid.color, solid.opacity);
  return o.l >= 0.92 && o.c <= 0.04;
}
