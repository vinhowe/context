// The cards' randomness, the same everywhere for the same seed (the phone ports it exactly,
// coherence-cards SPEC §4): FNV-1a of the seed's text, then mulberry32.

/** FNV-1a, 32 bits, of a string's UTF-16 code units. */
function fnv(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** A sequence in [0, 1) from a seed's text (mulberry32). */
export function rngOf(seed: string): () => number {
  let a = fnv(seed);
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One of `options`, each as likely as its weight. */
export function pick<T>(r: () => number, options: readonly (readonly [T, number])[]): T {
  let at = r() * options.reduce((n, [, w]) => n + w, 0);
  for (const [o, w] of options) if ((at -= w) < 0) return o;
  const last = options.at(-1);
  if (!last) throw new Error("nothing to pick");
  return last[0];
}

/** A hue in degrees from a seed: FNV-1a, finished as murmur3 finishes (it spreads where a plain
 *  hash bunches). */
export function hueOf(seed: string): number {
  let h = fnv(seed);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) % 360;
}
