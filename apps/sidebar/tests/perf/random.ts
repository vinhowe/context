// A seeded source of chance and of words, so a generated log is the same every run.

/** mulberry32: small, fast, and good enough to pick things. */
export class Rng {
  private s: number;

  constructor(seed: number) {
    this.s = seed >>> 0;
  }

  /** In [0, 1). */
  next(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** An integer in [lo, hi]. */
  int(lo: number, hi: number): number {
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }

  chance(p: number): boolean {
    return this.next() < p;
  }

  pick<T>(items: readonly T[]): T {
    const item = items[Math.floor(this.next() * items.length)];
    if (item === undefined) throw new Error("pick from nothing");
    return item;
  }

  /** Earlier items far more often (a power law over the order given). */
  skewed<T>(items: readonly T[], power = 2.2): T {
    const item = items[Math.floor(this.next() ** power * items.length)];
    if (item === undefined) throw new Error("pick from nothing");
    return item;
  }
}

const WORDS = (
  "the a blog outline job apps framing draft section idea plan why because maybe tomorrow " +
  "call email recipe pasta milk eggs read book chapter notes meeting review code bug fix " +
  "sidebar thread focus stance pin later week morning evening tired excited worried want " +
  "need should could first next last write think feel try again small bounded honest good " +
  "hard easy slow fast walk run gym sleep coffee friend family money rent tax letter"
).split(" ");

export function words(r: Rng, n: number): string {
  return Array.from({ length: n }, () => r.pick(WORDS)).join(" ");
}

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** An entry's text: mostly a line or two, some markdown, a few long ones (capped on screen). */
export function entryText(r: Rng): string {
  const roll = r.next();
  if (roll < 0.05) return Array.from({ length: r.int(15, 40) }, () => capital(words(r, r.int(4, 14)))).join("\n");
  if (roll < 0.15)
    return `${capital(words(r, 4))}\n\n- ${words(r, 5)}\n- **${words(r, 2)}** ${words(r, 4)}\n- ${words(r, 3)}`;
  if (roll < 0.2) return `${capital(words(r, 6))} [link](https://example.com/${words(r, 1)}) ${words(r, 4)}`;
  if (roll < 0.45) return `${capital(words(r, r.int(6, 14)))}.\n${capital(words(r, r.int(6, 20)))}.`;
  return capital(words(r, r.int(3, 16)));
}

export const threadTitle = (r: Rng): string => capital(words(r, r.int(1, 4)));

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A ULID-shaped id for `ms`, its random half from the seeded source. */
export function idAt(r: Rng, ms: number): string {
  let t = ms;
  let time = "";
  for (let i = 0; i < 10; i++) {
    time = ALPHABET.charAt(t % 32) + time;
    t = Math.floor(t / 32);
  }
  return time + Array.from({ length: 16 }, () => ALPHABET.charAt(r.int(0, 31))).join("");
}
