// A day line not done stays on the days after it by itself (docs/intentions.md): derived, never
// written, by the same rule on every device (held to carry.cases.json, which the phone reads too).
//
// A line is on day X, carried from C, when C is the latest day up to X it's committed to, X is
// less than CARRY_DAYS after C, and since then nothing ended it: on C it got no outcome, no day
// after C up to X declined it, and it isn't put off to a day after C, resolved, crossed off or deleted. On a
// carried day only facts that already land there say anything: done is a commit and a mark on
// that day (it's that day's own line then), letting it go is a decline, and undoing either puts it
// back as it was. A carried line keeps nothing that was for C (no time, part, length, aim, row
// it was with).
import type { Id } from "./events";
import type { Model } from "./model";
import { addDays, planFor, type DayItem } from "./plan";

/** A line is carried to the 6 days after its own. */
const CARRY_DAYS = 7;

export interface Carried {
  entry: Id;
  /** The day it's committed to (C). */
  day: string;
  /** Days since then: 1 to CARRY_DAYS - 1 (the views fade it). */
  age: number;
}

/** What's carried to `day`, oldest first, each day's in that day's order. */
export function carriedOn(m: Model, day: string): Carried[] {
  const seen = new Set<Id>();
  const out: Carried[] = [];
  for (let age = 1; age < CARRY_DAYS; age++) {
    const from = addDays(day, -age);
    const items = m.plans.days.get(from);
    if (!items) continue;
    for (const item of planFor(m, from)) {
      // (planFor has the day's breaks among its rows; they were only ever for that day.)
      if (!items.has(item.entry) || seen.has(item.entry)) continue;
      seen.add(item.entry);
      if (carries(m, item, from, day)) out.push({ entry: item.entry, day: from, age });
    }
  }
  return out.sort((a, b) => b.age - a.age);
}

/** Whether `entry` would be carried to `day` if nothing were chosen for it that day. */
export function carriedBefore(m: Model, entry: Id, day: string): boolean {
  for (let age = 1; age < CARRY_DAYS; age++) {
    const from = addDays(day, -age);
    const item = m.plans.days.get(from)?.get(entry);
    if (item) return item.choice === "in" && carries(m, item, from, addDays(day, -1));
  }
  return false;
}

/** Whether the line committed to `from` is still on `day`: `from` is its latest choice (so
 *  nothing was chosen for it since), nothing ended it, and it's never time for an app. */
function carries(m: Model, item: DayItem, from: string, day: string): boolean {
  if (item.outcome || item.app !== undefined || item.habit) return false;
  const e = m.get(item.entry);
  if (!e || e.deleted || e.state === "resolved" || e.crossed) return false;
  const opens = m.plans.waiting.get(item.entry);
  // Put off to a day after its own: that settled it (it's suggested when that day comes).
  if (opens && opens > from) return false;
  return ![...m.plans.daysOf(item.entry).keys()].some((d) => d > from && d <= day);
}
