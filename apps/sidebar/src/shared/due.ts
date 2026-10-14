// Due (docs/due.md): when something has to be done, and when you mean to start it. Yours on
// anything (`due {entry, day, lead?}`), or Canvas's on an item you've taken up (canvas.ts); yours
// stands over Canvas's. Its start day is the day it's put off until (`>`), else its due day less
// its lead time (three days unless said). From its start day it asks to be planned, until it's
// planned, done, finished, or not due any more; "not today" (a decline) quiets it for the day.
// The phone mirrors `asking` and `pastDue` (DueCases in day-proto, held to due.cases.json).
import type { CanvasItem } from "./canvas";
import type { Envelope, EventData, Id } from "./events";
import type { Draft, Model } from "./model";
import { addDays, dayOf } from "./plan";

/** Days before it's due you start, unless you've said. */
export const DEFAULT_LEAD = 3;

interface Said {
  /** None: when Canvas says. */
  day?: string;
  lead?: number;
}

/** What you've said is due, and when you'd start. */
export class Dues {
  private readonly said = new Map<Id, Said>();

  /** The latest said stands whole; a null day: not due any more. */
  say({ data }: Envelope<"due">): void {
    const { entry, day, lead } = data;
    if (day === null) this.said.delete(entry);
    else this.said.set(entry, { ...(day === undefined ? {} : { day }), ...(lead === undefined ? {} : { lead }) });
  }

  get(entry: Id): Said | undefined {
    return this.said.get(entry);
  }

  entries(): Id[] {
    return [...this.said.keys()];
  }

  /** What puts it back as it is now. */
  asNow(entry: Id): EventData["due"] {
    const s = this.said.get(entry);
    return s ? { entry, ...s } : { entry, day: null };
  }
}

export const DUE_APPLY: { due: (m: Model, ev: Envelope<"due">) => void } = {
  due: (m, ev) => {
    m.dues.say(ev);
  },
};

export const DUE_UNDO = {
  due: ({ data }: { data: EventData["due"] }, { model }: { model: Model }): Draft[] => [
    { type: "due", data: model.dues.asNow(data.entry) },
  ],
};

/** The day a Canvas item is due (a day starts at 4am, so 11:59pm is that day). */
export const canvasDay = (i: CanvasItem): string | undefined => (i.due ? dayOf(Date.parse(i.due)) : undefined);

/** When something's due, by whose word. */
interface Due {
  entry: Id;
  day: string;
  /** Your lead time, if you said one. */
  lead?: number;
  /** Canvas's date (you haven't said one). */
  canvas?: true;
}

/** When it's due: as you said, else as Canvas says of the item it's taken up from (with a lead
 *  you've said, if you have). */
export function dueOf(m: Model, entry: Id): Due | undefined {
  const mine = m.dues.get(entry);
  if (mine?.day) return { entry, ...mine, day: mine.day };
  const item = m.canvas.itemOf(entry);
  const day = item ? canvasDay(item) : undefined;
  const lead = mine?.lead === undefined ? {} : { lead: mine.lead };
  return day ? { entry, day, canvas: true, ...lead } : undefined;
}

/** When it starts: the day it's put off until, else its due day less its lead time. */
export const startOf = (m: Model, d: Due): string =>
  m.plans.waiting.get(d.entry) ?? addDays(d.day, -(d.lead ?? DEFAULT_LEAD));

/** Still yours to do: there, not finished, done on no day, and (from Canvas) not submitted nor
 *  gone. (Done on any day is done: it's one piece of work, not a habit.) */
export function stillToDo(m: Model, entry: Id): boolean {
  const e = m.get(entry);
  if (!e || e.deleted || e.state === "resolved") return false;
  const item = m.canvas.itemOf(entry);
  if (item && (item.gone || item.submitted)) return false;
  return ![...m.plans.daysOf(entry).values()].some((i) => i.outcome === "done");
}

/** Planned for today or a later day, and not settled there. */
const planned = (m: Model, entry: Id, today: string): boolean =>
  [...m.plans.daysOf(entry)].some(([day, i]) => day >= today && i.choice === "in" && !i.outcome);

/** Something due, asking to be planned today. */
export interface Asking {
  entry: Id;
  due: string;
  start: string;
  canvas?: true;
}

/** What's due and asking today: still to do, its start day come, not planned, and not said
 *  "not today" (a decline for today). Soonest due first. */
export function asking(m: Model, today: string): Asking[] {
  const ids = new Set([...m.dues.entries(), ...m.canvas.takenEntries()]);
  const out: Asking[] = [];
  for (const entry of ids) {
    const d = dueOf(m, entry);
    if (!d || !stillToDo(m, entry) || planned(m, entry, today)) continue;
    const start = startOf(m, d);
    if (start > today || m.plans.item(today, entry)?.choice === "out") continue;
    out.push({ entry, due: d.day, start, ...(d.canvas ? { canvas: true as const } : {}) });
  }
  return out.sort((a, b) => a.due.localeCompare(b.due) || a.start.localeCompare(b.start));
}

/** A plan that no longer fits its due day: planned for a later day (and not done), or put off
 *  until after it. The due day, if so. */
export function pastDue(m: Model, entry: Id, today: string): string | undefined {
  const d = dueOf(m, entry);
  if (!d || !stillToDo(m, entry)) return undefined;
  const later = [...m.plans.daysOf(entry)].some(([day, i]) => day > d.day && i.choice === "in" && !i.outcome);
  const opens = m.plans.waiting.get(entry);
  return later || (opens !== undefined && opens > today && opens > d.day) ? d.day : undefined;
}
