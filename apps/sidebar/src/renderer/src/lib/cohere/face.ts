// A card's face and what's printed on it, from its seed (the entry's id): a hue of its own; the face
// as dark and as coloured as Context's card body (#14162a) in OKLCH, darker still, in that hue; the
// words a light tint of it, as metallic ink; the foil's lacquer dyed for it; its grating's relief
// and its dot-matrix. The phone works these out the same way.
import { inGamut, linear, oklch, type Rgb } from "./colour";
import { dyeOf } from "./light";
import { hueOf, rngOf } from "./random";

const BODY = "#14162a";
/** The face darker than Context's body by this share of its lightness. */
const BODY_L = 0.72;
const INK_L = 0.87;
const INK_C = 1.4;

export interface Face {
  body: Rgb;
  ink: Rgb;
  /** Per wavelength, how much gets through one thickness of the foil's lacquer. */
  dye: number[];
  /** The grating's depth, nm. */
  relief: number;
  /** The dot-matrix: cell size (px), how far its grooves turn (rad), its spacing's spread, its tip. */
  cells: readonly [number, number, number, number];
}

export function faceOf(seed: string): Face {
  const [L, C] = oklch(linear(BODY));
  const h = (hueOf(seed) * Math.PI) / 180;
  const relief = 85 + 45 * rngOf(`${seed} relief`)();
  const cr = rngOf(`${seed} cells`);
  const cells = [1.3 + 1.3 * cr(), 0.15 + 0.45 * cr(), 0.04 + 0.08 * cr(), 0.02 + 0.06 * cr()] as const;
  return {
    body: inGamut(L * BODY_L, C * 1.3 * BODY_L, h),
    ink: inGamut(INK_L, C * INK_C, h),
    dye: dyeOf(seed, h),
    relief,
    cells,
  };
}
