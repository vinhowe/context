// The cards' looks are worked out the same everywhere: these are the prototype's own numbers
// (coherence-cards/reference/page.html), which the phone's port matches too.
import { describe, expect, it } from "vitest";
import { faceOf } from "./face";
import { quirksOf } from "./quirks";
import { hueOf } from "./random";

const SEEDS = [
  {
    seed: "01JCOHERE00000000000000001",
    hue: 230,
    pattern: 4,
    metal: "gold",
    pitchHi: 1609.9134759861045,
    filmNm: 301.05855976231396,
    ink: [0.43238688456309105, 0.7143500353744017, 0.8884397542609382],
    dye0: 0.8142522004527258,
    dye9: 0.3198576066332143,
    relief: 93.40743800043128,
    cells0: 1.556856525153853,
  },
  {
    seed: "sample entry",
    hue: 64,
    pattern: 4,
    metal: "silver",
    pitchHi: 1515.2695010299794,
    filmNm: 275.8803678583354,
    ink: [0.8620506278004366, 0.6123380580146386, 0.4288975861484867],
    dye0: 0.3266448814560258,
    dye9: 0.8479057025792562,
    relief: 96.47531127789989,
    cells0: 2.148069945257157,
  },
];

describe("a card's looks", () => {
  for (const s of SEEDS)
    it(`are the prototype's for ${s.seed}`, () => {
      const q = quirksOf(s.seed);
      const f = faceOf(s.seed);
      expect(hueOf(s.seed)).toBe(s.hue);
      expect([q.pattern, q.metal]).toEqual([s.pattern, s.metal]);
      expect(q.pitchHi).toBeCloseTo(s.pitchHi, 9);
      expect(q.filmNm).toBeCloseTo(s.filmNm, 9);
      f.ink.forEach((v, i) => {
        expect(v).toBeCloseTo(s.ink[i] ?? 0, 9);
      });
      expect(f.dye[0]).toBeCloseTo(s.dye0, 9);
      expect(f.dye[9]).toBeCloseTo(s.dye9, 9);
      expect(f.relief).toBeCloseTo(s.relief, 9);
      expect(f.cells[0]).toBeCloseTo(s.cells0, 9);
    });
});
