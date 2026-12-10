export interface OklchColor {
  l: number;
  c: number;
  h: number;
  a: number;
}

interface LinearRgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

const DARK_ADAPT_FIXED_L = 0.62;
const DARK_ADAPT_K = (1 - 2 * DARK_ADAPT_FIXED_L) / (DARK_ADAPT_FIXED_L * DARK_ADAPT_FIXED_L);

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function srgbToLinear(v: number): number {
  const c = clamp01(v);
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function sanitizeOklch(col: OklchColor): OklchColor {
  return {
    l: Number.isFinite(col.l) ? clamp01(col.l) : 0,
    c: Number.isFinite(col.c) ? Math.max(0, Math.min(0.5, col.c)) : 0,
    h: Number.isFinite(col.h) ? ((col.h % 360) + 360) % 360 : 0,
    a: Number.isFinite(col.a) ? clamp01(col.a) : 1,
  };
}

/**
 * Perceptual OKLCH light/dark polarity involution matching `canvas_math::Oklch::adapt_for_theme`.
 * Exact self-inverse with fixed point `L = 0.62`: black (`0`) <-> white (`1`), near-black (`0.145`) <-> off-white (`0.940`).
 */
export function adaptOklchForTheme(col: OklchColor, isDark: boolean): OklchColor {
  const s = sanitizeOklch(col);
  if (!isDark) return s;
  const denom = 1 + DARK_ADAPT_K * s.l;
  const invertedL = Math.abs(denom) > 1e-6 ? clamp01((1 - s.l) / denom) : clamp01(1 - s.l);
  return { l: invertedL, c: s.c, h: s.h, a: s.a };
}

function oklchToExtendedLinearSrgb(l: number, c: number, h: number): [number, number, number] {
  const rad = (h * Math.PI) / 180;
  const a = c * Math.cos(rad);
  const b = c * Math.sin(rad);
  const lPrime = l + 0.39633778 * a + 0.21580376 * b;
  const mPrime = l - 0.10556135 * a - 0.06385417 * b;
  const sPrime = l - 0.08948418 * a - 1.2914855 * b;
  const l3 = lPrime * lPrime * lPrime;
  const m3 = mPrime * mPrime * mPrime;
  const s3 = sPrime * sPrime * sPrime;
  return [
    4.0767417 * l3 - 3.3077116 * m3 + 0.23096994 * s3,
    -1.268438 * l3 + 2.6097574 * m3 - 0.34131938 * s3,
    -0.0041960863 * l3 - 0.7034186 * m3 + 1.7076147 * s3,
  ];
}

function linearSrgbToP3(rgb: readonly [number, number, number]): [number, number, number] {
  return [
    0.82246197 * rgb[0] + 0.17753803 * rgb[1],
    0.0331942 * rgb[0] + 0.9668058 * rgb[1],
    0.01708263 * rgb[0] + 0.07239744 * rgb[1] + 0.91051993 * rgb[2],
  ];
}

function linearP3ToSrgb(p3: readonly [number, number, number]): [number, number, number] {
  return [
    1.2249402 * p3[0] - 0.22494018 * p3[1],
    -0.04205696 * p3[0] + 1.042057 * p3[1],
    -0.01963755 * p3[0] - 0.07863605 * p3[1] + 1.0982736 * p3[2],
  ];
}

function inUnitCube(rgb: readonly [number, number, number]): boolean {
  return rgb[0] >= 0 && rgb[0] <= 1 && rgb[1] >= 0 && rgb[1] <= 1 && rgb[2] >= 0 && rgb[2] <= 1;
}

/** Convert perceptual OKLCH to Display-P3-gamut-mapped extended linear sRGB for WebGPU reticle uniforms. */
export function oklchToLinearRgba(col: OklchColor): LinearRgba {
  const { l, c, h, a } = sanitizeOklch(col);
  if (c <= 1e-6 || l <= 1e-6 || l >= 1 - 1e-6) {
    const v = clamp01(l * l * l);
    return { r: v, g: v, b: v, a };
  }
  const ext = oklchToExtendedLinearSrgb(l, c, h);
  if (inUnitCube(linearSrgbToP3(ext))) return { r: ext[0], g: ext[1], b: ext[2], a };
  let lo = 0;
  let hi = c;
  for (let i = 0; i < 12; i++) {
    const mid = 0.5 * (lo + hi);
    if (inUnitCube(linearSrgbToP3(oklchToExtendedLinearSrgb(l, mid, h)))) lo = mid;
    else hi = mid;
  }
  const p3 = linearSrgbToP3(oklchToExtendedLinearSrgb(l, lo, h));
  const clamped = linearP3ToSrgb([clamp01(p3[0]), clamp01(p3[1]), clamp01(p3[2])]);
  return { r: clamped[0], g: clamped[1], b: clamped[2], a };
}

/** Format an OKLCH color directly for CSS swatch rendering (preserving alpha when translucent). */
export function oklchToCss(col: OklchColor): string {
  const base = `${col.l.toFixed(3)} ${col.c.toFixed(3)} ${col.h.toFixed(1)}`;
  return col.a < 0.999 ? `oklch(${base} / ${clamp01(col.a).toFixed(3)})` : `oklch(${base})`;
}

/** Convert an `#rrggbb` color-picker hex string into perceptual OKLCH. */
export function hexToOklch(hex: string): OklchColor {
  const clean = hex.replace("#", "");
  const r = srgbToLinear(Number.parseInt(clean.slice(0, 2), 16) / 255);
  const g = srgbToLinear(Number.parseInt(clean.slice(2, 4), 16) / 255);
  const b = srgbToLinear(Number.parseInt(clean.slice(4, 6), 16) / 255);
  const l = Math.cbrt(Math.max(0, 0.41222147 * r + 0.53633254 * g + 0.051445993 * b));
  const m = Math.cbrt(Math.max(0, 0.2119035 * r + 0.68069955 * g + 0.10739696 * b));
  const s = Math.cbrt(Math.max(0, 0.08830246 * r + 0.28171884 * g + 0.6299787 * b));
  const okL = 0.21045426 * l + 0.7936178 * m - 0.004072047 * s;
  const okA = 1.9779985 * l - 2.4285922 * m + 0.4505937 * s;
  const okB = 0.025904037 * l + 0.78277177 * m - 0.80867577 * s;
  const c = Math.hypot(okA, okB);
  let h = (Math.atan2(okB, okA) * 180) / Math.PI;
  if (h < 0) h += 360;
  return { l: clamp01(okL), c: Math.max(0, Math.min(0.4, c)), h, a: 1 };
}
