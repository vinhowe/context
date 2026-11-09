// The week's aims as the phone says them (docs/intentions.md): `intend` puts an entry on a week,
// the one starting that Sunday (as a weekly habit's week does), with a rough length if said; per
// entry and week the latest stands, and nothing carries into the next one. (The Mac files a week's
// lines in its buffer, buffers.ts, and shows these beside them.) A day line serves an aim by being
// filed under it. The week asks for its aims on Sunday evening (weekAsks), with no fact: the phone
// pings, and here Today says so.
import type { Envelope, EventData, Id } from "./events";
import type { Draft, Model } from "./model";
import { addDays, dayOf, dayStart } from "./plan";

export interface Aim {
  entry: Id;
  /** How long it's meant to get that week, roughly. */
  minutes?: number;
  /** When it was put on the week: aims keep the order they were set in. */
  since: string;
}

export class Weeks {
  /** week (its Sunday) → entry → aim */
  private readonly byWeek = new Map<string, Map<Id, Aim>>();

  intend({ at, data }: Envelope<"intend">): void {
    let aims = this.byWeek.get(data.week);
    if (data.off) {
      aims?.delete(data.entry);
      return;
    }
    if (!aims) this.byWeek.set(data.week, (aims = new Map<Id, Aim>()));
    const since = aims.get(data.entry)?.since ?? at;
    aims.set(data.entry, { entry: data.entry, since, ...(data.minutes ? { minutes: data.minutes } : {}) });
  }

  /** A week's aims, in the order they were set. */
  aimsOf(week: string): Aim[] {
    return [...(this.byWeek.get(week)?.values() ?? [])].sort((a, b) => (a.since < b.since ? -1 : 1));
  }

  aim(week: string, entry: Id): Aim | undefined {
    return this.byWeek.get(week)?.get(entry);
  }
}

/** The day lines serving an aim that week: filed under it and on one of its days; and how many of
 *  them are done. */
export function linesUnder(m: Model, aim: Id, week: string): { lines: number; done: number } {
  const end = addDays(week, 6);
  let lines = 0;
  let done = 0;
  for (const entry of m.get(aim)?.members ?? []) {
    const days = [...m.plans.daysOf(entry)].filter(([d, i]) => d >= week && d <= end && i.choice === "in");
    if (!days.length) continue;
    lines++;
    if (days.some(([, i]) => i.outcome === "done")) done++;
  }
  return { lines, done };
}

/** The week a day is in: the date of its Sunday. */
export const weekOf = (day: string): string => addDays(day, -dayStart(day).getDay());

/** The month a day is in: "2026-11". */
export const monthOf = (day: string): string => day.slice(0, 7);

/** The week asks for its aims from 6pm on its Sunday until its day ends (4am Monday), while it has
 *  none (nothing in its buffer, no aim the phone said): passing writes nothing, so it can't ask for
 *  ever. */
export function weekAsks(m: Model, now: Date): boolean {
  const day = dayOf(now);
  if (dayStart(day).getDay() !== 0) return false;
  const evening = new Date(dayStart(day));
  evening.setHours(18);
  const buffer = m.buffers.of("week", day);
  const live = (id: Id): boolean => !!m.get(id) && !m.get(id)?.deleted;
  const queued = !!buffer && live(buffer) && m.members(buffer).length > 0;
  return now >= evening && !queued && m.weeks.aimsOf(day).every((a) => !live(a.entry));
}

/** The model's applier (only for entries it knows). */
export const WEEK_APPLY = {
  intend: (m: Model, ev: Envelope<"intend">): void => {
    if (m.entries.has(ev.data.entry)) m.weeks.intend(ev);
  },
};

/** What puts an entry's aim for the week back as it is now. */
export const WEEK_UNDO = {
  intend: ({ data }: { data: EventData["intend"] }, { model }: { model: Model }): Draft[] => {
    const was = model.weeks.aim(data.week, data.entry);
    const back = was ? { ...(was.minutes ? { minutes: was.minutes } : {}) } : { off: true };
    return [{ type: "intend", data: { entry: data.entry, week: data.week, ...back } }];
  },
};
