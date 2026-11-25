// Pins: entries held up, as filed in a thread, as part of what that thread means to you now, or
// with no thread, overall (above any one pursuit: a loose entry, or a whole thread). A pin has a
// term; when it ends the pin is due, still pinned, asking to be renewed, rewritten or let
// go. Pins stay few by upkeep, not by a rule, and nothing drops out unless you say so. The facts
// are pin and unpin (events.ts); per entry and thread, the latest stands. The queries take the day
// explicitly, so they're plain functions of the log and the clock.
import type { Id } from "./events";
import type { Model } from "./model";

export interface Pin {
  entry: Id;
  /** null: overall. */
  thread: Id | null;
  /** The day the term ends (it's due from then); null: always. */
  until: string | null;
  /** When it was first pinned there (renewing keeps it). */
  since: string;
}

const key = (thread: Id | null, entry: Id) => `${thread ?? ""} ${entry}`;

/** A row of the pins table (livestore/pinned.ts), checked. */
function pinFrom(v: unknown): Pin | null {
  if (typeof v !== "object" || v === null) return null;
  const r = v as Record<string, unknown>;
  if (typeof r.entry !== "string" || typeof r.thread !== "string" || typeof r.since !== "string") return null;
  return {
    entry: r.entry,
    thread: r.thread || null,
    until: typeof r.until === "string" ? r.until : null,
    since: r.since,
  };
}

/** The pins as the table has them, read when asked (again after a pin or an unpin: `stale`). */
export class Pins {
  private kept: Map<string, Pin> | null = null;

  private readonly rows: () => readonly unknown[];

  constructor(rows: () => readonly unknown[]) {
    this.rows = rows;
  }

  stale(): void {
    this.kept = null;
  }

  private all(): Map<string, Pin> {
    if (this.kept) return this.kept;
    const out = new Map<string, Pin>();
    for (const r of this.rows()) {
      const p = pinFrom(r);
      if (p) out.set(key(p.thread, p.entry), p);
    }
    return (this.kept = out);
  }

  get(thread: Id | null, entry: Id): Pin | undefined {
    return this.all().get(key(thread, entry));
  }

  /** Every pin, held or not (see `pinsAll`), in the order first pinned. */
  list(): Pin[] {
    return [...this.all().values()];
  }
}

/** A pin holds while its entry is in view and, in a thread, still filed there, the thread in view
 *  too. (Unfiling or deleting doesn't unpin: undo brings the pin back with them.) */
function holds(m: Model, p: Pin): boolean {
  const e = m.get(p.entry);
  if (!e || e.deleted) return false;
  if (p.thread === null) return true;
  const t = m.get(p.thread);
  return !!t && !t.deleted && e.filings.has(p.thread);
}

const newestFirst = (a: Pin, b: Pin) => (a.since < b.since ? 1 : a.since > b.since ? -1 : 0);

/** Every pin that holds, newest first. */
export function pinsAll(m: Model): Pin[] {
  return m.pins
    .list()
    .filter((p) => holds(m, p))
    .sort(newestFirst);
}

/** The pin on an entry as filed in a thread (null: overall), if it holds. */
export function pinOf(m: Model, entry: Id, thread: Id | null): Pin | undefined {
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
    .filter((p) => isDue(p, today) && (p.thread === null || m.get(p.thread)?.state !== "resolved"))
    .sort((a, b) => cmp(a.until ?? "", b.until ?? "") || cmp(a.since, b.since));
}
