// Some features can only be used when there's something to use them on: dd on a row from
// yesterday needs something yesterday left open, x on Also needs a thread that got time off the plan. A feature
// never used tells little if it never had the chance, so the report asks the event log, day by
// day, what Today had: replayed to the start of the day for what it opens with (from
// yesterday, suggested, pins due), and to its end for what the day gathered (a plan, Also).
import type { Ev } from "../shared/model";
import { fromYesterday } from "../shared/yesterday";
import { addDays, dayOf, dayStart, planFor, suggestions } from "../shared/plan";
import { pinsDue } from "../shared/pins";
import { alsoOn } from "../shared/record";
import { Timeline } from "../shared/timeline";

export type Situation = "yesterday" | "suggested" | "pins-due" | "plan" | "also";

/** The days from the first event's to `last`, each with what Today had to act on. */
export function chancesByDay(evs: Ev[], last: string): Map<string, Set<Situation>> {
  const sorted = [...evs].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const out = new Map<string, Set<Situation>>();
  const firstEv = sorted[0];
  if (!firstEv) return out;
  const t = new Timeline();
  let i = 0;
  const upTo = (when: number) => {
    const from = i;
    while (i < sorted.length && Date.parse(sorted[i]?.at ?? "") < when) i++;
    t.add(sorted.slice(from, i));
  };
  for (let day = dayOf(Date.parse(firstEv.at)); day <= last; day = addDays(day, 1)) {
    const had = new Set<Situation>();
    upTo(dayStart(day).getTime());
    if (fromYesterday(t.model, day).length) had.add("yesterday");
    if (suggestions(t.model, day).length) had.add("suggested");
    if (pinsDue(t.model, day).length) had.add("pins-due");
    const end = Math.min(dayStart(addDays(day, 1)).getTime(), Date.now());
    upTo(end);
    if (planFor(t.model, day).length) had.add("plan");
    if (alsoOn(t.model, day, end).length) had.add("also");
    out.set(day, had);
  }
  return out;
}
