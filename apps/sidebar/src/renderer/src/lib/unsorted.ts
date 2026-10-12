// Today's Unsorted: what you caught and haven't placed. Entries in no thread from the last week,
// the hot ones first (a stance of 4 or 5, or pinned overall), then the newest;
// five at a time (lately.ts). After a week an entry fades from here on its own, still in No thread
// (the threads view): a missed week never piles up. Each row sorts with the usual keys: f files
// it, S makes it a thread of its own, P pins it, 1–5 says how hot, D drops it.
import { stanceOf, type Entry, type Model } from "$shared/model";
import { isBreak } from "$shared/plan";
import { daysBefore } from "./recency";

/** How long an entry in no thread stays in Unsorted. */
const UNSORTED_DAYS = 7;

/** How hot a loose entry is: its stance, a pin overall counting as a 4. */
const heat = (m: Model, e: Entry): number => Math.max(stanceOf(e) ?? 0, m.pins.get(null, e.id) ? 4 : 0);

/** Entries in no thread from the last week, the hot ones (4 and 5) first, then the newest. */
export function unsortedOf(m: Model, now: number): Entry[] {
  const since = daysBefore(now, UNSORTED_DAYS);
  const hot = (e: Entry): number => (heat(m, e) >= 4 ? heat(m, e) : 0);
  // A habit for one day only is kept, not caught (habits.ts): it's no capture waiting to be placed.
  const habitDay = (e: Entry): boolean => [...m.plans.daysOf(e.id).values()].some((i) => i.habit === true);
  return m
    .unfiled()
    .filter((e) => !isBreak(m, e.id)) // (a break stands for time in the plan, not a capture)
    .filter((e) => e.createdAt >= since && !habitDay(e))
    .sort((a, b) => hot(b) - hot(a) || (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
}
