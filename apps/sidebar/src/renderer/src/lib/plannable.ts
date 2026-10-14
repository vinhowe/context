// What C's finder lists to plan (planpicker.ts), and what :today plans by its name: what's been on
// the plan in the last two weeks, the latest day first, then the threads, most recently in first.
// Not what's finished, a break or a habit (a habit asks for itself), nor what's out of sight
// (private).
import { isBreak, addDays } from "$shared/plan";
import { titleOf, type Entry, type Id, type Model } from "$shared/model";
import { store } from "./store.svelte";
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

/** What can be planned on `day` by name, with what's on it already (`onDay`: to plan again, not
 *  to offer). */
export function plannable(day: string, { onDay = false } = {}): Entry[] {
  const m = store.model;
  const ids = [...plannedLately(m, day), ...view.topThreads.map((t) => t.id)];
  const ok = (e: Entry | undefined): e is Entry =>
    !!e && !e.deleted && e.state !== "resolved" && !view.hidden.has(e.id) && !isBreak(m, e.id);
  const seen = new Set<Id>();
  const out: Entry[] = [];
  for (const id of ids) {
    const e = m.get(id);
    if (seen.has(id) || !ok(e) || (!onDay && m.plans.item(day, id)?.choice === "in")) continue;
    seen.add(id);
    if (titleOf(e).trim()) out.push(e);
  }
  return out;
}
