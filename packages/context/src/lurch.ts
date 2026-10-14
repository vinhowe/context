// Stutters while you scroll a watched site, seen and not felt by the computer: now and then the
// screen freezes on a snapshot of itself, lurches the way you were scrolling, sidebars and all,
// holds, and snaps back to the live page (half the time it lurches the other way), which went on scrolling underneath. A view transition
// does it (Chrome draws the snapshot and moves it; nothing on the page is held busy, and scrolling
// stays Chrome's). All the time, from the first second (the user: no slow boil): a long one about
// every second of scrolling.

interface Lurch {
  /** How far the screen lurches (px), and for how long it holds (ms). */
  px: number;
  ms: number;
  /** The other way from your scrolling (half the time, at random: the user's word). */
  against: boolean;
}

/** How far the screen lurches (px), how long it holds (ms), and how often (ms apart). */
const PX: readonly [number, number] = [120, 260];
const MS: readonly [number, number] = [250, 550];
const EVERY = 800;

const within = ([lo, hi]: readonly [number, number], r: number): number => lo + (hi - lo) * r;

export class Lurches {
  private next = 0;

  /** `random`: 0 to 1 (Math.random, or a test's). */
  constructor(private readonly random: () => number = Math.random) {}

  /** You scrolled at `now`: a lurch now, if one's due. */
  due(now: number): Lurch | null {
    if (this.next === 0) this.next = now + this.random() * EVERY; // the first, just ahead
    if (now < this.next) return null;
    this.next = now + EVERY * (0.5 + this.random()); // the next, about `EVERY` on
    return { px: within(PX, this.random()), ms: within(MS, this.random()), against: this.random() < 0.5 };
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

/** The screen lurches as when scrolling `down` (the page goes up), or the other way if it's to go
 *  against your scrolling, and snaps back. */
export function lurch({ px, ms, against }: Lurch, scrollingDown: boolean): void {
  const down = scrollingDown !== against;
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
