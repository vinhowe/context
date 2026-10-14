// Looks: time spent on an app, seen (Threshold, the browser extension, watching its tab), never
// planned (that's a break: breaks.ts) and never a thread: an app is named as breaks name them
// ("X", "YouTube"). Each `look` says all of it and the latest for its id stands; one still going
// is said again every minute, so one not said again within two minutes ended at its `to`.
import type { Envelope, Id } from "./events";
import type { Model } from "./model";

interface Look {
  id: Id;
  app: string;
  /** When (ms). */
  from: number;
  to: number;
  /** Still going on: said again within two minutes. */
  going: boolean;
}

/** A look not said again within this long is over. */
const SAID_AGAIN_MS = 2 * 60_000;

export class Looks {
  private readonly byId = new Map<Id, Look>();

  say({ data }: Envelope<"look">): void {
    const from = Date.parse(data.from);
    const to = Date.parse(data.to);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return;
    this.byId.set(data.id, { id: data.id, app: data.app, from, to, going: false });
  }

  /** Every look, oldest first, as of `now`: one still going runs to now. */
  all(now = Date.now()): Look[] {
    return [...this.byId.values()]
      .map((l) => (now - l.to < SAID_AGAIN_MS ? { ...l, to: Math.max(l.to, now), going: true } : l))
      .sort((a, b) => a.from - b.from);
  }
}

/** The model's applier for looks. */
export const LOOK_APPLY: { look: (m: Model, ev: Envelope<"look">) => void } = {
  look: (m, ev) => {
    m.looks.say(ev);
  },
};
