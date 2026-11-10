// What's due but not asking yet (docs/due.md), for what a line written onto the day can be
// (plannable.ts): what's due soon, its start day still to come.
import { dueOf, startOf, stillToDo } from "$shared/due";
import type { Entry, Id, Model } from "$shared/model";
import { addDays } from "$shared/plan";

/** How far ahead what's due soon is offered. */
const SOON_DAYS = 14;

interface DueRow {
  entry: Entry;
  due: string;
  start: string;
}

const byDue = (a: DueRow, b: DueRow): number => a.due.localeCompare(b.due) || a.start.localeCompare(b.start);

const plannedFrom = (m: Model, id: Id, today: string): boolean =>
  [...m.plans.daysOf(id)].some(([day, i]) => day >= today && i.choice === "in" && !i.outcome);

/** Due within two weeks, its start day still to come, not planned. */
export function dueSoon(m: Model, today: string): DueRow[] {
  const last = addDays(today, SOON_DAYS);
  return m.dues
    .entries()
    .flatMap((id) => {
      const d = dueOf(m, id);
      const e = m.get(id);
      if (!d || !e || d.day > last || !stillToDo(m, id) || plannedFrom(m, id, today)) return [];
      const start = startOf(m, d);
      return start > today ? [{ entry: e, due: d.day, start }] : [];
    })
    .sort(byDue);
}
