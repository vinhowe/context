// Stutters while you scroll a watched site, seen and not felt by the computer: now and then the
// screen freezes on a snapshot of itself, lurches the way you were scrolling, sidebars and all,
// holds, and snaps back to the live page, which went on scrolling underneath. A view transition
// does it (Chrome draws the snapshot and moves it; nothing on the page is held busy, and scrolling
// stays Chrome's). Like the cast (overlay.ts) they get worse with the day's time on the app: none
// in the first minute, then one every few seconds of scrolling; at the worst, a long one about
// every second (the user: often).

interface Lurch {
  /** How far the screen lurches (px), and for how long it holds (ms). */
  px: number;
  ms: number;
}

type Range = readonly [number, number];
interface Level {
  px: Range;
  ms: Range;
  every: number;
}

/** Just past the first minute, and at the worst: how far, how long, and how often (ms apart). */
const MILDEST: Level = { px: [30, 70], ms: [120, 240], every: 4000 };
const WORST: Level = { px: [120, 260], ms: [250, 550], every: 1000 };

const between = (a: number, b: number, g: number): number => a + (b - a) * g;
/** A point `r` (0 to 1) along the range `g` of the way from mildest to worst. */
const at = (mild: Range, worst: Range, g: number, r: number): number => {
  const [lo, hi] = [between(mild[0], worst[0], g), between(mild[1], worst[1], g)];
  return lo + (hi - lo) * r;
};

export class Lurches {
  private next = 0;

  /** `random`: 0 to 1 (Math.random, or a test's). */
  constructor(private readonly random: () => number = Math.random) {}

  /** You scrolled at `now`, `g` gone (0 to 1): a lurch now, if one's due. */
  due(now: number, g: number): Lurch | null {
    if (g <= 0) return null;
    const every = between(MILDEST.every, WORST.every, g);
    if (this.next === 0) this.next = now + this.random() * every; // the first, somewhere ahead
    if (now < this.next) return null;
    this.next = now + every * (0.5 + this.random()); // the next, about `every` on
    return { px: at(MILDEST.px, WORST.px, g, this.random()), ms: at(MILDEST.ms, WORST.ms, g, this.random()) };
  }
}

const CLASS = "context-lurch";
const STYLE_ID = "context-lurch-style";

/** The snapshot's moves, in the page's own stylesheet (a view transition's parts are the page's):
 *  only while one of these is running, marked by a class on the page's root. */
function style(): void {
  if (document.getElementById(STYLE_ID)) return;
  const s = document.createElement("style");
  s.id = STYLE_ID;
  s.textContent = `@keyframes context-lurch{0%{transform:translateY(0)}18%,100%{transform:translateY(var(--context-lurch))}}
:root.${CLASS}::view-transition-old(root){animation:context-lurch var(--context-lurch-ms) cubic-bezier(.2,.9,.3,1) both}
:root.${CLASS}::view-transition-new(root){animation:none;opacity:0}
:root.${CLASS}::view-transition-group(root){animation-duration:var(--context-lurch-ms)}`;
  document.head.append(s);
}

/** The screen lurches `down` (as when scrolling down: the page goes up) and snaps back. */
export function lurch({ px, ms }: Lurch, down: boolean): void {
  if (!("startViewTransition" in document)) return;
  style();
  const root = document.documentElement;
  if (root.classList.contains(CLASS)) return; // one at a time
  root.style.setProperty("--context-lurch", `${String(down ? -px : px)}px`);
  root.style.setProperty("--context-lurch-ms", `${String(ms)}ms`);
  root.classList.add(CLASS);
  const t = document.startViewTransition(() => undefined);
  void t.finished.finally(() => {
    root.classList.remove(CLASS);
  });
}
