// What a day actually held, beside its plan: time spent in each thread (from focus visits), what
// was written in it that day, the threads that got real time without being planned, and where an
// unsettled commitment went next. All of it is derived from facts the log already has.
import type { Entry, Id, Model, Visit } from "./model";
import { addDays, dayOf, dayStart } from "./plan";

const visible = (m: Model, id: Id): boolean => {
  const e = m.get(id);
  return !!e && !e.deleted;
};

/** Less time than this in a thread doesn't make it "also" part of the day. */
const ALSO_MINUTES = 10;

/** How much of a visit falls between two times (an open one runs until `now`), in ms. */
function within(v: Visit, from: number, to: number, now: number): number {
  const start = Math.max(from, Date.parse(v.start));
  const end = Math.min(to, v.end ? Date.parse(v.end) : now);
  return Math.max(0, end - start);
}

/** Minutes focused in each thread during a day. */
function minutesOn(m: Model, day: string, now: number): Map<Id, number> {
  const from = dayStart(day).getTime();
  const to = dayStart(addDays(day, 1)).getTime();
  const ms = new Map<Id, number>();
  for (const v of m.visits) ms.set(v.thread, (ms.get(v.thread) ?? 0) + within(v, from, to, now));
  return new Map([...ms].map(([id, t]) => [id, Math.floor(t / 60_000)]));
}

/** Minutes spent focused in a thread during a day: what fills a commitment's limit. */
export function focusMinutes(m: Model, thread: Id, day: string, now: number): number {
  return minutesOn(m, day, now).get(thread) ?? 0;
}

export interface Also {
  entry: Id;
  minutes: number;
}

/** Threads that got real time that day without being on its plan, most time first. */
export function alsoOn(m: Model, day: string, now: number): Also[] {
  return [...minutesOn(m, day, now)]
    .filter(([id, minutes]) => minutes >= ALSO_MINUTES && m.plans.item(day, id)?.choice !== "in")
    .filter(([id]) => visible(m, id))
    .map(([entry, minutes]) => ({ entry, minutes }))
    .sort((a, b) => b.minutes - a.minutes);
}

/** What was written in an entry (a thread) that day, oldest first, apart from the day's aim. */
export function wroteOn(m: Model, entry: Id, day: string): Entry[] {
  const aim = m.plans.item(day, entry)?.aim;
  return m.members(entry).filter((e) => e.id !== aim && dayOf(Date.parse(e.createdAt)) === day);
}

/** The next day after `day` that an entry was committed to, if any (where an unsettled
 *  commitment went). */
export function movedTo(m: Model, entry: Id, day: string): string | undefined {
  return [...m.plans.days]
    .filter(([d, items]) => d > day && items.get(entry)?.choice === "in")
    .map(([d]) => d)
    .sort()[0];
}
