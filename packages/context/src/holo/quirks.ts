// What makes a card's foil its own, as no two printed cards are quite alike: drawn from a reading's
// id (so a reading always looks the same, and no two alike). The frame's pattern (cracked ice, a
// linear rainbow, rings, a starburst, or cosmos glitter) and how it's cut (facet size, how far they
// tip, how the grooves lie, their pitch); the metal (silver, gold, rose, cobalt); how much light
// goes into colour and how much to mirror; where rings and rays are centred; how the pattern sits
// (offset); the picture's grating and its icon's tiles; a little glitter; a scratch or two; how it
// bows; the foil's grain; the thickness of its laminate's coating, and so the colour of its sheen.

export interface Quirks {
  /** 0 cracked ice, 1 linear rainbow, 2 rings, 3 starburst, 4 cosmos (foil.wgsl frameFoil). */
  pattern: number;
  cell: number;
  tip: number;
  /** How far the grooves stray from `bias` (0, all one way; 1, any way). */
  spread: number;
  bias: number;
  pitchLo: number;
  pitchHi: number;
  tint: readonly [number, number, number];
  /** A warm metal (gold, rose): the card's plates are warm too (holocss.ts). */
  warm: boolean;
  eta: number;
  mirror: number;
  /** Where rings and rays are centred, as a share of the card's width and height. */
  center: readonly [number, number];
  offset: readonly [number, number];
  scratches: number;
  artAngle: number;
  tile: number;
  sparkle: number;
  /** The card's bow: the slope of its surface at its edges, across and down (no card lies flat). */
  bow: readonly [number, number];
  /** The foil's grain, as the blur it gives the room's lights in it (its roughness). */
  grain: number;
  /** The laminate coating's thickness (nm), and how much its thin film colours the gloss. */
  filmNm: number;
  filmAmount: number;
}

/** A small, good random sequence from a seed (mulberry32). */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seedOf(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** One of `options`, each as likely as its weight. */
function pick<T>(r: () => number, options: readonly (readonly [T, number])[]): T {
  let at = r() * options.reduce((n, [, w]) => n + w, 0);
  for (const [o, w] of options) if ((at -= w) < 0) return o;
  const last = options.at(-1);
  if (!last) throw new Error("nothing to pick");
  return last[0];
}

const METALS: readonly (readonly [readonly [number, number, number], number])[] = [
  [[1, 1, 1], 0.4],
  [[1, 0.77, 0.4], 0.3],
  [[1, 0.78, 0.82], 0.15],
  [[0.72, 0.84, 1], 0.15],
];

export function quirksOf(id: string): Quirks {
  const r = random(seedOf(id));
  const between = (lo: number, hi: number): number => lo + (hi - lo) * r();
  // Each pattern as likely as the next (cracked ice, once most of them, is what you notice).
  const pattern = pick(r, [
    [0, 1],
    [1, 1],
    [2, 1],
    [3, 1],
    [4, 1],
  ]);
  const tint = pick(r, METALS);
  const pitchLo = between(750, 1000);
  return {
    pattern,
    cell: between(5, 11),
    tip: between(0.04, 0.2),
    spread: between(0.25, 1),
    bias: between(0, Math.PI),
    pitchLo,
    pitchHi: pitchLo + between(300, 700),
    tint,
    warm: tint[2] < 0.9,
    eta: between(0.4, 0.65),
    mirror: between(0.25, 0.45),
    // A starburst's centre on the card (its rays then show); rings may be centred off it.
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
