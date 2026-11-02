// A wait that counts only while its page is in front (the user: the countdown carries on only while
// the tab is focused, pausing when it's in the background): the tab visible and its window focused.
// Asked every so often (each a quarter second, the covers' ticks), it adds the time since it was
// last asked, if the page is in front now; a gap longer than a second (the tab's timers slowed in
// the background, just brought back) counts as a second at most.

/** Whether the page is in front: its tab visible, its window focused. */
const inFront = (): boolean => document.visibilityState === "visible" && document.hasFocus();

const GAP_MS = 1000;

export class Stopwatch {
  private counted = 0;
  private last: number | null = null;

  constructor(
    private readonly running: () => boolean = inFront,
    private readonly clock: () => number = Date.now,
  ) {}

  /** Brought up to now; the time counted so far (ms). */
  tick(): number {
    const now = this.clock();
    if (this.last !== null && this.running()) this.counted += Math.min(now - this.last, GAP_MS);
    this.last = now;
    return this.counted;
  }

  /** The time counted so far (ms), as of the last tick. */
  get elapsed(): number {
    return this.counted;
  }
}
