// Random stutters while you scroll a watched site: now and then the page freezes for a moment, a
// real freeze of the page (its own thread held busy), not a show of one. Chrome scrolls on a thread
// of its own, so a busy page alone doesn't stop the scroll: content.ts listens for scrolling in a
// way that makes Chrome wait for the page first, and the input that came during a freeze is
// swallowed, so the scroll stops dead and loses that motion rather than catching up. Like the cast (overlay.ts)
// they get worse with the day's time on the app: none in the first minute; at the worst, a freeze
// of up to most of a second every couple of seconds of scrolling. Made to slow the feed down, as
// slow pages are known to be used less.

/** At the worst: the shortest and longest freeze, and the mean time between them (ms). */
const WORST = { shortest: 250, longest: 900, every: 2500 };
/** Just past the first minute: shorter, and rarer. */
const MILDEST = { shortest: 80, longest: 220, every: 12_000 };

const between = (a: number, b: number, g: number): number => a + (b - a) * g;

export class Stutters {
  private next = 0;
  /** The last freeze, from and to (ms). */
  private frozen = { from: 0, to: 0 };

  /** `random`: 0 to 1 (Math.random, or a test's). */
  constructor(private readonly random: () => number = Math.random) {}

  /** You scrolled at `now`, `g` gone (0 to 1): how long to freeze now, if at all (0: not now). */
  due(now: number, g: number): number {
    if (g <= 0) return 0;
    const every = between(MILDEST.every, WORST.every, g);
    if (this.next === 0) this.next = now + this.random() * every; // the first, somewhere ahead
    if (now < this.next) return 0;
    this.next = now + every * (0.5 + this.random()); // the next, about `every` on
    const [lo, hi] = [between(MILDEST.shortest, WORST.shortest, g), between(MILDEST.longest, WORST.longest, g)];
    const ms = lo + (hi - lo) * this.random();
    this.frozen = { from: now, to: now + ms };
    return ms;
  }

  /** Input from `at` (ms) came during a freeze: it's lost, not caught up on. */
  swallowed(at: number): boolean {
    return at >= this.frozen.from && at <= this.frozen.to;
  }
}

/** Hold the page's thread for `ms`: nothing on it moves meanwhile. */
export function freeze(ms: number): void {
  const until = performance.now() + ms;
  while (performance.now() < until) {
    // (held on purpose)
  }
}
