// How long a thread stays in view (Recent, and Suggested's threads active lately): making one
// costs nothing, nothing ever needs closing, and each holds its place by how often you've come
// back to it. A day you came back is a day you made it, wrote in it (an entry or a thread filed
// in it), edited what's in it, planned it, or pinned something there. Being in it, and a task's
// time, aren't coming back: they put it in view that day (recency.ts), not after. A thread you
// came back to on one day is held a day past the last time; one you came back to on many, for
// weeks of quiet. Worked out from facts the log already keeps; nothing here is one of its own.
import { isThread, type Id, type Model } from "$shared/model";
import { pinsAll } from "$shared/pins";
import { dayOf, dayStart } from "$shared/plan";

const DAY_MS = 24 * 60 * 60_000;
/** The longest anything is held past the last time you came back to it, in days. */
const LONGEST = 21;

/** Days held past the last time, for a thread you've come back to on `days` days: 1, 3, 5, … */
export const holdOf = (days: number): number => Math.min(LONGEST, 2 * days - 1);

type Came = (thread: Id, at: string) => void;

/** Made, written in (filed into: an entry, or a thread inside it), and edited in. */
function written(m: Model, came: Came): void {
  for (const e of m.entries.values()) {
    if (e.deleted) continue;
    came(e.id, e.createdAt);
    for (const f of e.filings.values()) came(f.thread, f.at);
    if (e.versions > 1 && !isThread(e)) for (const thread of e.filings.keys()) came(thread, e.activeAt);
  }
}

/** Planned (when it was chosen, and the day it was for once that day has come): put in a day's
 *  thread (docs/day-threads.md), or committed to a day as before them; and pinned in. */
function plannedOrPinned(m: Model, today: string, threads: readonly Id[], came: Came): void {
  const onDay = (id: Id, day: string, at: string): void => {
    came(id, at);
    if (day <= today) came(id, dayStart(day).toISOString());
  };
  for (const id of threads) {
    for (const [day, item] of m.plans.daysOf(id)) if (item.choice === "in") onDay(id, day, item.since);
    for (const [t, f] of m.get(id)?.filings ?? []) {
      const day = m.buffers.dayOf(t);
      if (day) onDay(id, day, f.at);
    }
  }
  for (const p of pinsAll(m)) if (p.thread) came(p.thread, p.since);
}

/** Until when each of `threads` is held (an ISO time). */
export function heldOf(m: Model, today: string, threads: readonly Id[]): Map<Id, string> {
  const live = new Set(threads);
  const days = new Map<Id, Set<string>>();
  const last = new Map<Id, string>();
  const came: Came = (thread, at) => {
    if (!live.has(thread) || !at) return;
    let seen = days.get(thread);
    if (!seen) days.set(thread, (seen = new Set()));
    seen.add(dayOf(Date.parse(at)));
    if (at > (last.get(thread) ?? "")) last.set(thread, at);
  };
  written(m, came);
  plannedOrPinned(m, today, threads, came);
  const out = new Map<Id, string>();
  for (const [thread, at] of last) {
    const hold = holdOf(days.get(thread)?.size ?? 1);
    out.set(thread, new Date(Date.parse(at) + hold * DAY_MS).toISOString());
  }
  return out;
}
