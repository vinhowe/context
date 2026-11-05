// What yesterday left open (docs/intentions.md; the user, 2026-11-05: a day line is "what today is
// about", so it ends with its day; "we can borrow yesterday's … but they shouldn't pile over").
// Nothing carries over: a line is on a day only if it's committed to it. What's still open from
// the day before is offered on today, folded apart from the Plan, to borrow (a commit to today),
// finish (x) or let go (dd); ignored, it isn't offered the day after. Derived, never written, by
// the same rule on every device (held to yesterday.cases.json, which the phone reads too).
//
// A line is offered on day X when it's committed to X−1, and since then nothing ended it: on X−1
// it got no outcome, nothing was chosen for it on X (a commit, or a decline: letting it go), and it
// isn't put off to a later day, resolved, crossed off or deleted. Time for an app and habits are
// never offered.
import type { Id } from "./events";
import type { Model } from "./model";
import { addDays, planFor, type DayItem } from "./plan";

export interface FromYesterday {
  entry: Id;
  /** The day it was committed to: the day before. */
  day: string;
}

/** What `day` is offered from the day before, in that day's order. */
export function fromYesterday(m: Model, day: string): FromYesterday[] {
  const from = addDays(day, -1);
  const items = m.plans.days.get(from);
  if (!items) return [];
  // (planFor has the day's breaks among its rows; they were only ever for that day.)
  return planFor(m, from)
    .filter((item) => items.has(item.entry) && open(m, item, from, day))
    .map((item) => ({ entry: item.entry, day: from }));
}

/** Whether `entry` would be offered on `day` if nothing were chosen for it that day (taking it off
 *  today's plan then lets it go, so it isn't offered back). */
export function offeredWithout(m: Model, entry: Id, day: string): boolean {
  const from = addDays(day, -1);
  const item = m.plans.days.get(from)?.get(entry);
  return !!item && item.choice === "in" && open(m, item, from, from);
}

/** Whether the line committed to `from` is still open on `day`: `from` is its latest choice (so
 *  nothing was chosen for it since), nothing ended it, and it's never time for an app. */
function open(m: Model, item: DayItem, from: string, day: string): boolean {
  if (item.outcome || item.app !== undefined || item.habit) return false;
  const e = m.get(item.entry);
  if (!e || e.deleted || e.state === "resolved" || e.crossed) return false;
  const opens = m.plans.waiting.get(item.entry);
  // Put off to a day after its own: that settled it (it's suggested when that day comes).
  if (opens && opens > from) return false;
  return ![...m.plans.daysOf(item.entry).keys()].some((d) => d > from && d <= day);
}
