// Due (docs/due.md): when something has to be done, and when you mean to start it, in your word
// (`due {entry, day, lead?}`). Its start day is the day it's put off until (`>`), else its due day less
// its lead time (three days unless said). From its start day it asks to be planned, until it's
// planned, done, finished, or not due any more; "not today" (a decline) quiets it for the day.
// The phone mirrors `asking` and `pastDue` (DueCases in day-proto, held to due.cases.json).
import type { Envelope, EventData, Id } from "./events";
import type { Draft, Model } from "./model";
import { addDays } from "./plan";
import { daysOf, doneDays, doneOn } from "./daythreads";

/** Days before it's due you start, unless you've said. */
export const DEFAULT_LEAD = 3;

interface Said {
  /** None: only a lead (once said of a Canvas item), so not due. */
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

/** When something's due. */
interface Due {
  entry: Id;
  day: string;
  /** Your lead time, if you said one. */
  lead?: number;
}

/** When it's due, as you said. */
export function dueOf(m: Model, entry: Id): Due | undefined {
  const mine = m.dues.get(entry);
  return mine?.day ? { entry, ...mine, day: mine.day } : undefined;
}

/** When it starts: the day it's put off until, else its due day less its lead time. */
export const startOf = (m: Model, d: Due): string =>
  m.plans.waiting.get(d.entry) ?? addDays(d.day, -(d.lead ?? DEFAULT_LEAD));

/** Still yours to do: there, not finished nor crossed off, and done on no day. (Done on any day is
 *  done: it's one piece of work, not a habit.) */
export function stillToDo(m: Model, entry: Id): boolean {
  const e = m.get(entry);
  if (!e || e.deleted || e.state === "resolved" || e.crossed === true) return false;
  return doneDays(m, entry).length === 0;
}

/** On today's thread or a later day's (daythreads.ts), and not done there. */
const planned = (m: Model, entry: Id, today: string): boolean =>
  daysOf(m, entry).some((day) => day >= today && !doneOn(m, entry, day));

/** Something due, asking to be planned today. */
export interface Asking {
  entry: Id;
  due: string;
  start: string;
}

/** What's due and asking today: still to do, its start day come, not planned, and not said
 *  "not today" (a decline for today). Soonest due first. */
export function asking(m: Model, today: string): Asking[] {
  const out: Asking[] = [];
  for (const entry of m.dues.entries()) {
    const d = dueOf(m, entry);
    if (!d || !stillToDo(m, entry) || planned(m, entry, today)) continue;
    const start = startOf(m, d);
    if (start > today || m.plans.item(today, entry)?.choice === "out") continue;
    out.push({ entry, due: d.day, start });
  }
  return out.sort((a, b) => a.due.localeCompare(b.due) || a.start.localeCompare(b.start));
}

/** A plan that no longer fits its due day: planned for a later day (and not done), or put off
 *  until after it. The due day, if so. */
export function pastDue(m: Model, entry: Id, today: string): string | undefined {
  const d = dueOf(m, entry);
  if (!d || !stillToDo(m, entry)) return undefined;
  const later = daysOf(m, entry).some((day) => day > d.day && !doneOn(m, entry, day));
  const opens = m.plans.waiting.get(entry);
  return later || (opens !== undefined && opens > today && opens > d.day) ? d.day : undefined;
}
