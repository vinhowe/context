// Pins: entries held up, as filed in a thread, as part of what that thread means to you now. A pin
// has a term; when it ends the pin is due, still pinned, asking to be renewed, rewritten or let
// go. Pins stay few by upkeep, not by a rule, and nothing drops out unless you say so. The facts
// are pin and unpin (events.ts); per entry and thread, the latest stands. The queries take the day
// explicitly, so they're plain functions of the log and the clock.
import type { Envelope, Id } from "./events";
import type { Model } from "./model";

export interface Pin {
  entry: Id;
  thread: Id;
  /** The day the term ends (it's due from then); null: always. */
  until: string | null;
  /** When it was first pinned there (renewing keeps it). */
  since: string;
}

const key = (thread: Id, entry: Id) => `${thread} ${entry}`;

export class Pins {
  private readonly byKey = new Map<string, Pin>();

  get(thread: Id, entry: Id): Pin | undefined {
    return this.byKey.get(key(thread, entry));
  }

  /** Every pin, held or not (see `pinsAll`), in the order first pinned. */
  list(): Pin[] {
    return [...this.byKey.values()];
  }

  pin({ at, data }: Envelope<"pin">): void {
    const pin = this.get(data.thread, data.entry);
    if (pin) pin.until = data.until;
    else this.byKey.set(key(data.thread, data.entry), { ...data, since: at });
  }

  unpin({ data }: Envelope<"unpin">): void {
    this.byKey.delete(key(data.thread, data.entry));
  }
}

/** The model's appliers for pins (only for entries and threads it knows). */
export const PIN_APPLY: {
  pin: (m: Model, ev: Envelope<"pin">) => void;
  unpin: (m: Model, ev: Envelope<"unpin">) => void;
} = {
  pin: (m, ev) => {
    if (m.entries.has(ev.data.entry) && m.entries.has(ev.data.thread)) m.pins.pin(ev);
  },
  unpin: (m, ev) => {
    m.pins.unpin(ev);
  },
};

/** A pin holds while its entry is still filed in the thread and neither is deleted. (Unfiling
 *  or deleting doesn't unpin: undo brings the pin back with them.) */
function holds(m: Model, p: Pin): boolean {
  const e = m.get(p.entry);
  const t = m.get(p.thread);
  return !!e && !e.deleted && !!t && !t.deleted && e.filings.has(p.thread);
}

const newestFirst = (a: Pin, b: Pin) => (a.since < b.since ? 1 : a.since > b.since ? -1 : 0);

/** Every pin that holds, newest first. */
export function pinsAll(m: Model): Pin[] {
  return m.pins
    .list()
    .filter((p) => holds(m, p))
    .sort(newestFirst);
}

/** The pin on an entry as filed in a thread, if it holds. */
export function pinOf(m: Model, entry: Id, thread: Id): Pin | undefined {
  const p = m.pins.get(thread, entry);
  return p && holds(m, p) ? p : undefined;
}

/** Its term has ended: from `until` on. */
export const isDue = (p: Pin, today: string): boolean => p.until !== null && p.until <= today;

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Pins asking to be looked at again, longest due first (then in the order pinned). A finished
 *  or let-go thread's pins don't ask. */
export function pinsDue(m: Model, today: string): Pin[] {
  return pinsAll(m)
    .filter((p) => isDue(p, today) && m.get(p.thread)?.state !== "resolved")
    .sort((a, b) => cmp(a.until ?? "", b.until ?? "") || cmp(a.since, b.since));
}
