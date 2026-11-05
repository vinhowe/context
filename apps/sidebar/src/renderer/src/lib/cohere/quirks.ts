// What makes a card's foil its own (Context's quirks.ts, packages/context/src/holo, with a real
// metal for its tint), drawn from a seed in a fixed order: the phone draws the same, so a card looks
// the same on both. Change the order and every card changes.
import { pick, rngOf } from "./random";

type Metal = "silver" | "gold" | "copper" | "aluminium";

export interface Quirks {
  /** 0 cracked ice, 1 linear rainbow, 2 rings, 3 starburst, 4 cosmos (foil.wgsl frameFoil). */
  pattern: number;
  cell: number;
  tip: number;
  spread: number;
  bias: number;
  pitchLo: number;
  pitchHi: number;
  metal: Metal;
  eta: number;
  mirror: number;
  /** Where rings and rays are centred, as a share of the card's width and height. */
  center: readonly [number, number];
  offset: readonly [number, number];
  scratches: number;
  artAngle: number;
  tile: number;
  sparkle: number;
  bow: readonly [number, number];
  grain: number;
  filmNm: number;
  filmAmount: number;
}

export function quirksOf(seed: string): Quirks {
  const r = rngOf(seed);
  const between = (lo: number, hi: number): number => lo + (hi - lo) * r();
  const pattern = Math.floor(r() * 5);
  // Context's metals, as likely as its tints were (silver, gold, rose, cobalt), as real ones.
  const metal = pick<Metal>(r, [
    ["silver", 0.4],
    ["gold", 0.3],
    ["copper", 0.15],
    ["aluminium", 0.15],
  ]);
  const pitchLo = between(750, 1000);
  return {
    pattern,
    cell: between(5, 11),
    tip: between(0.04, 0.2),
    spread: between(0.25, 1),
    bias: between(0, Math.PI),
    pitchLo,
    pitchHi: pitchLo + between(300, 700),
    metal,
    eta: between(0.4, 0.65),
    mirror: between(0.25, 0.45),
    center: pattern === 3 ? [between(0.15, 0.85), between(0.1, 0.6)] : [between(-0.2, 1.2), between(-0.2, 1.2)],
    offset: [between(0, 500), between(0, 500)],
    scratches: pick(r, [
      [0, 0.4],
      [1, 0.3],
      [2, 0.2],
      [3, 0.1],
    ]),
    artAngle: between(0, Math.PI),
    tile: between(26, 42),
    sparkle: pattern === 4 ? 0.45 : r() < 0.3 ? 0.06 : 0,
    bow: [between(-0.06, 0.06), between(-0.04, 0.04)],
    grain: between(0.04, 0.1),
    filmNm: between(260, 460),
    filmAmount: between(0.5, 0.9),
  };
}
