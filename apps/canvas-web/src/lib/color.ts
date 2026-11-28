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

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function srgbToLinear(v: number): number {
  const c = clamp01(v);
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** Convert perceptual OKLCH to linear sRGB for WebGPU/2D reticle uniforms. */
export function oklchToLinearRgba(col: OklchColor): LinearRgba {
  const rad = (col.h * Math.PI) / 180;
  const a = col.c * Math.cos(rad);
  const b = col.c * Math.sin(rad);
  const lPrime = col.l + 0.39633778 * a + 0.21580376 * b;
  const mPrime = col.l - 0.10556135 * a - 0.06385417 * b;
  const sPrime = col.l - 0.08948418 * a - 1.2914855 * b;
  const l3 = lPrime * lPrime * lPrime;
  const m3 = mPrime * mPrime * mPrime;
  const s3 = sPrime * sPrime * sPrime;
  return {
    r: clamp01(4.0767417 * l3 - 3.3077116 * m3 + 0.23096994 * s3),
    g: clamp01(-1.268438 * l3 + 2.6097574 * m3 - 0.34131938 * s3),
    b: clamp01(-0.0041960863 * l3 - 0.7034186 * m3 + 1.7076147 * s3),
    a: clamp01(col.a),
  };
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
