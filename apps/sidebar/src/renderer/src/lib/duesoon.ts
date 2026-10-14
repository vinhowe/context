// What's due but not asking yet (docs/due.md), for C's finder and Today's choosing line: what needs
// a start (Canvas's, due within the week, no start of yours yet: setting one is an action item),
// and what's due soon (its start day still to come). And Canvas's items not taken up whose start
// day has come, for Time to start beside due.ts's asking (which is entries alone, as the phone's).
import { courseShort, type CanvasItem } from "$shared/canvas";
import { canvasDay, DEFAULT_LEAD, dueOf, startOf, stillToDo } from "$shared/due";
import type { Entry, Id, Model } from "$shared/model";
import { addDays } from "$shared/plan";
import { canvasRow } from "./canvasview";

/** How far ahead a Canvas item asks for a start. */
const NEED_DAYS = 7;
/** How far ahead C lists what's due soon. */
const SOON_DAYS = 14;
/** How long a Canvas item not taken up stays under Time to start once it's past due. */
const LATE_DAYS = 7;

export interface DueRow {
  entry: Entry;
  due: string;
  start: string;
  /** From Canvas: its course, by its code ("CS 401"). */
  course?: string;
}

const byDue = (a: DueRow, b: DueRow): number => a.due.localeCompare(b.due) || a.start.localeCompare(b.start);

const plannedFrom = (m: Model, id: Id, today: string): boolean =>
  [...m.plans.daysOf(id)].some(([day, i]) => day >= today && i.choice === "in" && !i.outcome);

/** A start of yours: a due day of your own, or put off until a day (>). */
const startSaid = (m: Model, id: Id): boolean => !!m.dues.get(id) || m.plans.waiting.has(id);

interface Open {
  item: CanvasItem;
  due: string;
  taken?: Entry;
}

/** Canvas's items still to do, not muted, due by `until`, with the entry you took each up as. */
function canvasOpen(m: Model, until: string): Open[] {
  return [...m.canvas.items.values()].flatMap((item) => {
    const due = canvasDay(item);
    if (!due || due > until || item.gone || item.submitted || m.canvas.isMuted(item.course)) return [];
    const taken = m.canvas.entryOf(m, item.item);
    if (taken && !stillToDo(m, taken.id)) return [];
    return [{ item, due, ...(taken ? { taken } : {}) }];
  });
}

/** Canvas's, due within the week, its start day still to come, and no start of yours yet. */
export function needsStart(m: Model, today: string): DueRow[] {
  return canvasOpen(m, addDays(today, NEED_DAYS))
    .flatMap(({ item, due, taken }) => {
      const start = addDays(due, -DEFAULT_LEAD);
      if (start <= today) return [];
      if (taken && (startSaid(m, taken.id) || plannedFrom(m, taken.id, today))) return [];
      return [{ entry: taken ?? canvasRow(m, item), due, start, course: courseShort(item) }];
    })
    .sort(byDue);
}

/** Canvas's items not taken up whose start day has come (or that are lately past due). */
export function canvasStarting(m: Model, today: string): DueRow[] {
  return canvasOpen(m, addDays(today, DEFAULT_LEAD))
    .filter(({ taken, due }) => !taken && due >= addDays(today, -LATE_DAYS))
    .map(({ item, due }) => ({
      entry: canvasRow(m, item),
      due,
      start: addDays(due, -DEFAULT_LEAD),
      course: courseShort(item),
    }))
    .sort(byDue);
}

/** Due within two weeks, its start day still to come, not planned, not needing a start. */
export function dueSoon(m: Model, today: string): DueRow[] {
  const needing = new Set(needsStart(m, today).map((r) => r.entry.id));
  const last = addDays(today, SOON_DAYS);
  const ids = new Set([...m.dues.entries(), ...m.canvas.takenEntries()]);
  return [...ids]
    .flatMap((id) => {
      const d = dueOf(m, id);
      const e = m.get(id);
      if (!d || !e || d.day > last || needing.has(id) || !stillToDo(m, id) || plannedFrom(m, id, today)) return [];
      const start = startOf(m, d);
      return start > today ? [{ entry: e, due: d.day, start }] : [];
    })
    .sort(byDue);
}
