// The light the foil sums over its 16 wavelengths (400 to 700 nm), the metals under its lacquer, and
// the lacquer's dye: each, per wavelength, as the shader takes them (foil.wgsl).
import { rngOf } from "./random";

const WAVELENGTHS = 16;
const lambda = (k: number): number => 400 + 18.75 * (k + 0.5);

/** The room's light at each wavelength, as linear sRGB (rgb and a pad, for the shader's array of
 *  vec4): the CIE 1931 matching functions (Wyman, Sloan and Shirley's fit), kept signed (a single
 *  wavelength is more saturated than sRGB can say; clamped one by one, they'd sum to a pink white),
 *  times the lamps' light (daylight LEDs: a narrow blue from the chip at 450 nm, the phosphor's broad
 *  yellow-orange, the dip at cyan between), each channel balanced so the lamp sums to white. */
export function spectrum(): Float32Array<ArrayBuffer> {
  const lobe = (x: number, mu: number, lo: number, hi: number): number => {
    const t = (x - mu) / (x < mu ? lo : hi);
    return Math.exp(-0.5 * t * t);
  };
  const lamp = (l: number): number =>
    Math.exp(-0.5 * ((l - 450) / 11) ** 2) + 0.75 * Math.exp(-0.5 * ((l - 580) / 62) ** 2) + 0.1;
  const table = new Float32Array(WAVELENGTHS * 4);
  const sum = [0, 0, 0];
  for (let k = 0; k < WAVELENGTHS; k++) {
    const l = lambda(k);
    const X =
      1.056 * lobe(l, 599.8, 37.9, 31.0) + 0.362 * lobe(l, 442.0, 16.0, 26.7) - 0.065 * lobe(l, 501.1, 20.4, 26.2);
    const Y = 0.821 * lobe(l, 568.8, 46.9, 40.5) + 0.286 * lobe(l, 530.9, 16.3, 31.1);
    const Z = 1.217 * lobe(l, 437.0, 11.8, 36.0) + 0.681 * lobe(l, 459.0, 26.0, 13.8);
    const rgb = [
      3.2406 * X - 1.5372 * Y - 0.4986 * Z,
      -0.9689 * X + 1.8758 * Y + 0.0415 * Z,
      0.0557 * X - 0.204 * Y + 1.057 * Z,
    ];
    rgb.forEach((v, c) => {
      table[k * 4 + c] = v * lamp(l);
      sum[c] = (sum[c] ?? 0) + v * lamp(l);
    });
  }
  for (let k = 0; k < WAVELENGTHS; k++)
    for (let c = 0; c < 3; c++) table[k * 4 + c] = (table[k * 4 + c] ?? 0) / (sum[c] ?? 1);
  return table;
}

/** Measured head-on reflectance of the foil's metals, between these points. */
const CURVES = {
  silver: [
    [400, 0.86],
    [450, 0.92],
    [500, 0.95],
    [600, 0.97],
    [700, 0.97],
  ],
  aluminium: [
    [400, 0.92],
    [550, 0.92],
    [650, 0.9],
    [700, 0.89],
  ],
  gold: [
    [400, 0.38],
    [470, 0.37],
    [500, 0.47],
    [520, 0.6],
    [550, 0.82],
    [600, 0.91],
    [650, 0.95],
    [700, 0.97],
  ],
  copper: [
    [400, 0.47],
    [450, 0.52],
    [500, 0.55],
    [550, 0.6],
    [580, 0.75],
    [600, 0.88],
    [650, 0.95],
    [700, 0.97],
  ],
} as const satisfies Record<string, readonly (readonly [number, number])[]>;

function along(pts: readonly (readonly [number, number])[], l: number): number {
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const z = pts[i];
    if (a && z && l <= z[0]) return a[1] + ((z[1] - a[1]) * (l - a[0])) / (z[0] - a[0]);
  }
  return pts.at(-1)?.[1] ?? 1;
}

/** A metal's reflectance at each of the 16 wavelengths. */
export const metalOf = (m: keyof typeof CURVES): number[] =>
  Array.from({ length: WAVELENGTHS }, (_, k) => along(CURVES[m], lambda(k)));

/** How deep the dye is: its absorbance is per this much of a lacquer thickness. */
const DYE = 0.35;

type Absorb = (l: number) => number;
const band =
  (c: number, w: number, a: number): Absorb =>
  (l) =>
    a * Math.exp(-0.5 * ((l - c) / w) ** 2);
const below =
  (c: number, w: number, a: number): Absorb =>
  (l) =>
    a / (1 + Math.exp((l - c) / w));
/** A band with its vibronic shoulder, about 1300 per cm higher in energy (shorter), a little smaller. */
const withShoulder = (c: number, w: number, a: number, r: number): Absorb => {
  const sc = 1e7 / (1e7 / c + 1300);
  const sa = a * (0.45 + 0.3 * r);
  return (l) => band(c, w, a)(l) + band(sc, w * 0.8, sa)(l);
};

/** The dye's features, by the hue (degrees): warm, a long-pass edge (sometimes a weak red band);
 *  green to cyan, a window (an edge, and a red band with its shoulder); blue, a broad band over
 *  yellow and red and a little violet; violet to pink, a green band, so both ends get through. */
function featuresOf(deg: number, x: readonly number[]): Absorb[] {
  const at = (i: number): number => x[i] ?? 0;
  if (deg >= 20 && deg < 110) {
    const cut = 595 - (deg - 20) * 1.05 + (at(0) - 0.5) * 20;
    const red = at(2) < 0.5 ? [band(650 + 40 * at(3), 18, 0.6 + 0.6 * at(4))] : [];
    return [below(cut, 6 + 14 * at(1), 3.2), ...red];
  }
  if (deg >= 110 && deg < 220) {
    const mid = 560 - ((deg - 110) / 110) * 80 + (at(0) - 0.5) * 16;
    return [
      below(mid - 40 - 20 * at(1), 8 + 8 * at(2), 3),
      withShoulder(mid + 110 + 30 * at(3), 32 + 16 * at(4), 3, at(5)),
    ];
  }
  if (deg >= 220 && deg < 290)
    return [withShoulder(600 + 30 * at(0), 38 + 14 * at(1), 2.8, at(2)), below(415, 7, 0.6 + 0.8 * at(3))];
  const c = 530 + (((deg + 70) % 360) / 90) * 40 + (at(0) - 0.5) * 16;
  return [withShoulder(c, 24 + 14 * at(1), 3, at(2))];
}

/** The lacquer's dye for a card of that hue (radians): how much of each wavelength gets through one
 *  thickness. Often a trace second dye too, a narrow band that drops one colour out of the rainbow.
 *  (The degrees are worked out from the radians as the prototype does, so a hue on a family's edge
 *  falls the same side on every device.) */
export function dyeOf(seed: string, h: number): number[] {
  const r = rngOf(`${seed} dye`);
  const x = Array.from({ length: 8 }, r);
  const terms = featuresOf(((h * 180) / Math.PI + 360) % 360, x);
  if ((x[6] ?? 1) < 0.6) {
    const t = rngOf(`${seed} trace`);
    terms.push(band(420 + 270 * t(), 8 + 10 * t(), 0.8 + 1.2 * t()));
  }
  return Array.from({ length: WAVELENGTHS }, (_, k) => Math.exp(-DYE * terms.reduce((a, f) => a + f(lambda(k)), 0)));
}

/** The foil's colour as a flat card shows it (in the corner, not rendered): white light off the
 *  metal and through the lacquer, in and out, as linear sRGB. */
export function foilFlat(dye: readonly number[], metal: readonly number[]): [number, number, number] {
  const table = spectrum();
  const c: [number, number, number] = [0, 0, 0];
  for (let k = 0; k < WAVELENGTHS; k++) {
    const through = (dye[k] ?? 1) ** 2 * (metal[k] ?? 1);
    for (let i = 0; i < 3; i++) c[i] = (c[i] ?? 0) + (table[k * 4 + i] ?? 0) * through;
  }
  return [Math.max(0, c[0]), Math.max(0, c[1]), Math.max(0, c[2])];
}
