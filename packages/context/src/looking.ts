// A page's looks: time actually spent on it. Something happening while it can be seen (input, a
// video playing) starts one or keeps it going; 30s with nothing, or the page out of sight, ends it
// at the last thing that happened, and coming back within 30s goes on with the same look. Each is
// said as it starts, again every minute while it goes on, and as it ends (the latest stands:
// apps/sidebar/src/shared/looks.ts).

export interface Said {
  id: string;
  app: string;
  /** When (ms). */
  from: number;
  to: number;
  /** Said as it ends. */
  over: boolean;
}

/** Nothing happening for this long, the look is over. */
const IDLE_MS = 30_000;
/** Something happened within this long: the count runs on to now. */
const LIVE_MS = 5000;
/** A look going on is said again this often. */
const AGAIN_MS = 60_000;

export class Looker {
  private look: (Said & { said: number }) | null = null;

  constructor(
    private readonly app: string,
    private readonly say: (s: Said) => void,
    private readonly newId: () => string,
  ) {}

  /** Something happened on the page, while it could be seen. */
  active(now: number): void {
    const l = this.look;
    if (l && (!l.over || now - l.to <= IDLE_MS)) {
      const resumed = l.over;
      l.to = now;
      l.over = false;
      if (resumed || now - l.said >= AGAIN_MS) this.tell(now);
      return;
    }
    this.look = { id: this.newId(), app: this.app, from: now, to: now, said: now, over: false };
    this.tell(now);
  }

  /** The look going on, if any: its id and how long it's been, counting on to now while
   *  something happened in the last few seconds (held at the last thing, once it's quiet, so the
   *  count never runs on into time that won't be counted). */
  current(now: number): { id: string; ms: number } | null {
    const l = this.look;
    if (!l || l.over) return null;
    return { id: l.id, ms: (now - l.to < LIVE_MS ? now : l.to) - l.from };
  }

  /** A few seconds on: said again each minute, and over 30s after the last thing that happened. */
  tick(now: number): void {
    const l = this.look;
    if (!l || l.over) return;
    if (now - l.to > IDLE_MS) this.away(now);
    else if (now - l.said >= AGAIN_MS) this.tell(now);
  }

  /** The page can't be seen any more (hidden, another window in front, closed): over now. */
  away(now: number): void {
    const l = this.look;
    if (!l || l.over) return;
    l.over = true;
    this.tell(now);
  }

  private tell(now: number): void {
    const l = this.look;
    if (!l) return;
    l.said = now;
    this.say({ id: l.id, app: l.app, from: l.from, to: l.to, over: l.over });
  }
}
