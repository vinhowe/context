// The colours of the spectrum, for the foil (foil.wgsl sums over 16 wavelengths, 400 to 700 nm):
// the CIE 1931 matching functions, by Wyman, Sloan and Shirley's multi-lobe fit, as linear sRGB;
// and what makes white light, spread over all 16, sum to white.

const WAVELENGTHS = 16;

const lobe = (x: number, mu: number, below: number, above: number): number => {
  const t = (x - mu) / (x < mu ? below : above);
  return Math.exp(-0.5 * t * t);
};

/** Each wavelength's colour (rgb and a pad, for the shader's array of vec4), and the scale for white. */
export function spectrum(): { table: Float32Array<ArrayBuffer>; norm: number } {
  const table = new Float32Array(WAVELENGTHS * 4);
  let sumY = 0;
  for (let k = 0; k < WAVELENGTHS; k++) {
    const l = 400 + (300 / WAVELENGTHS) * (k + 0.5);
    const X =
      1.056 * lobe(l, 599.8, 37.9, 31.0) + 0.362 * lobe(l, 442.0, 16.0, 26.7) - 0.065 * lobe(l, 501.1, 20.4, 26.2);
    const Y = 0.821 * lobe(l, 568.8, 46.9, 40.5) + 0.286 * lobe(l, 530.9, 16.3, 31.1);
    const Z = 1.217 * lobe(l, 437.0, 11.8, 36.0) + 0.681 * lobe(l, 459.0, 26.0, 13.8);
    table[k * 4] = Math.max(0, 3.2406 * X - 1.5372 * Y - 0.4986 * Z);
    table[k * 4 + 1] = Math.max(0, -0.9689 * X + 1.8758 * Y + 0.0415 * Z);
    table[k * 4 + 2] = Math.max(0, 0.0557 * X - 0.204 * Y + 1.057 * Z);
    sumY += Y;
  }
  return { table, norm: 1 / sumY };
}
