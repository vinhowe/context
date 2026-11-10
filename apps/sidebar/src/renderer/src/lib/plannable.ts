// What a line written onto the day (:today, the Plan's add line) is, by its name, before it's
// something new: in this order, what's due soon (docs/due.md), what was put off until today, what's been on the plan in the last two weeks (the latest
// day first), what's unsorted (in no thread, from the last week), then the threads, most recently
// in first. Not what's finished, a break, nameless, or out of sight (private).
import { isBreak, addDays, suggestions } from "$shared/plan";
import { titleOf, type Entry, type Id, type Model } from "$shared/model";
import { dueSoon } from "./duesoon";
import { store } from "./store.svelte";
import { unsortedOf } from "./unsorted";
import { view } from "./view.svelte";

/** How far back a day's plan offers its rows again. */
const BACK_DAYS = 14;

function plannedLately(m: Model, day: string): Id[] {
  const out: Id[] = [];
  for (let back = 1; back <= BACK_DAYS; back++)
    for (const [id, item] of m.plans.days.get(addDays(day, -back)) ?? [])
      if (item.choice === "in" && !item.habit && !item.app) out.push(id);
  return out;
}

function inOrder(m: Model, day: string): Entry[] {
  const today = view.today;
  const get = (id: Id): Entry[] => {
    const e = m.get(id);
    return e ? [e] : [];
  };
  return [
    ...dueSoon(m, today).map((r) => r.entry),
    ...suggestions(m, day).flatMap((s) => get(s.entry)),
    ...plannedLately(m, day).flatMap(get),
    ...unsortedOf(m, Date.now()),
    ...view.topThreads,
  ];
}

/** An entry, not finished, a break, private or nameless. */
const nameable = (m: Model, e: Entry): boolean =>
  !e.deleted && e.state !== "resolved" && !view.hidden.has(e.id) && !isBreak(m, e.id) && !!titleOf(e).trim();

/** What a line written onto `day` can be, by its name, each once. */
export function plannable(day: string): Entry[] {
  const m = store.model;
  const seen = new Set<Id>();
  return inOrder(m, day).filter((e) => !seen.has(e.id) && nameable(m, e) && seen.add(e.id));
}
