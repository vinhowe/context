// The colours of the spectrum, for the foil (foil.wgsl sums over 16 wavelengths, 400 to 700 nm):
// the CIE 1931 matching functions, by Wyman, Sloan and Shirley's multi-lobe fit, as linear sRGB.
// A single wavelength is more saturated than a screen can show, so its sRGB has a negative part;
// that's kept (clipped before the sum, it skews white toward red), and only the foil's final
// colour is clipped. Then each channel is scaled so the lamp's white light, spread over all 16,
// sums to exactly white: as a camera balanced to the lamp sees it. So norm is 1.

const WAVELENGTHS = 16;

const lobe = (x: number, mu: number, below: number, above: number): number => {
  const t = (x - mu) / (x < mu ? below : above);
  return Math.exp(-0.5 * t * t);
};

/** One wavelength (nm) as linear sRGB, signed. */
function rgbOf(l: number): [number, number, number] {
  const X =
    1.056 * lobe(l, 599.8, 37.9, 31.0) + 0.362 * lobe(l, 442.0, 16.0, 26.7) - 0.065 * lobe(l, 501.1, 20.4, 26.2);
  const Y = 0.821 * lobe(l, 568.8, 46.9, 40.5) + 0.286 * lobe(l, 530.9, 16.3, 31.1);
  const Z = 1.217 * lobe(l, 437.0, 11.8, 36.0) + 0.681 * lobe(l, 459.0, 26.0, 13.8);
  return [
    3.2406 * X - 1.5372 * Y - 0.4986 * Z,
    -0.9689 * X + 1.8758 * Y + 0.0415 * Z,
    0.0557 * X - 0.204 * Y + 1.057 * Z,
  ];
}

/** Each wavelength's colour (rgb and a pad, for the shader's array of vec4), white-balanced. */
export function spectrum(): { table: Float32Array<ArrayBuffer>; norm: number } {
  const table = new Float32Array(WAVELENGTHS * 4);
  const sum = [0, 0, 0];
  const rgbs = Array.from({ length: WAVELENGTHS }, (_, k) => rgbOf(400 + (300 / WAVELENGTHS) * (k + 0.5)));
  for (const rgb of rgbs) rgb.forEach((v, c) => (sum[c] = (sum[c] ?? 0) + v));
  rgbs.forEach((rgb, k) => rgb.forEach((v, c) => (table[k * 4 + c] = v / (sum[c] ?? 1))));
  return { table, norm: 1 };
}
