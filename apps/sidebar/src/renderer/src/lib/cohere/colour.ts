// Colour for the cards: sRGB hex to linear, and linear sRGB to and from OKLCH (Björn Ottosson's
// OKLab), and a colour pulled back into sRGB by its chroma.

export type Rgb = readonly [number, number, number];

/** "#rrggbb" as linear sRGB. */
export function linear(hex: string): Rgb {
  const c = (i: number): number => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return [c(1), c(3), c(5)];
}

/** Linear sRGB as an sRGB CSS colour. */
export function css(c: Rgb): string {
  const e = (v: number): number => Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
  return `rgb(${String(e(c[0]))} ${String(e(c[1]))} ${String(e(c[2]))})`;
}

/** Linear sRGB as OKLCH: lightness, chroma, hue in radians. */
export function oklch([r, g, b]: Rgb): Rgb {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(A, B), Math.atan2(B, A)];
}

/** OKLCH as linear sRGB, unclamped. */
function fromOklch(L: number, C: number, h: number): Rgb {
  const A = C * Math.cos(h);
  const B = C * Math.sin(h);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [
    4.0767416621 * l - 3.3077085 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/** OKLCH as linear sRGB, its chroma taken down (by 8% a step) until it fits. */
export function inGamut(L: number, C: number, h: number): Rgb {
  let c = C;
  for (; c > 0.001; c *= 0.92) {
    if (fromOklch(L, c, h).every((x) => x >= -1e-4 && x <= 1 + 1e-4)) break;
  }
  const [r, g, b] = fromOklch(L, c, h);
  return [clamp01(r), clamp01(g), clamp01(b)];
}
