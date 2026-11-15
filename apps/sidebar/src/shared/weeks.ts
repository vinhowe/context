// The week (docs/intentions.md): which week a day is in (the one starting that Sunday, as a weekly
// habit's week does), and its month; how many of the lines filed under one of its aims are done;
// and when it asks for its aims (weekAsks), with no fact: the phone pings, and here Today says so.
// A week's aims are what's in its buffer (buffers.ts). (`intend`, the phone's aims until
// 2026-11-08, is in the log and read by nothing.)
import type { Id } from "./events";
import type { Model } from "./model";
import { addDays, dayOf, dayStart } from "./plan";
import { daysOf, doneOn } from "./daythreads";

/** The day lines serving an aim that week: filed under it and in one of its days' threads
 *  (daythreads.ts); and how many of them are done (on one of those days). */
export function linesUnder(m: Model, aim: Id, week: string): { lines: number; done: number } {
  const end = addDays(week, 6);
  let lines = 0;
  let done = 0;
  for (const entry of m.get(aim)?.members ?? []) {
    const days = daysOf(m, entry).filter((d) => d >= week && d <= end);
    if (!days.length) continue;
    lines++;
    if (days.some((d) => doneOn(m, entry, d))) done++;
  }
  return { lines, done };
}

/** The week a day is in: the date of its Sunday. */
export const weekOf = (day: string): string => addDays(day, -dayStart(day).getDay());

/** The month a day is in: "2026-11". */
export const monthOf = (day: string): string => day.slice(0, 7);

/** The week asks for its aims from 6pm on its Sunday until its day ends (4am Monday), while its
 *  buffer has none: passing writes nothing, so it can't ask for ever. */
export function weekAsks(m: Model, now: Date): boolean {
  const day = dayOf(now);
  if (dayStart(day).getDay() !== 0) return false;
  const evening = new Date(dayStart(day));
  evening.setHours(18);
  const buffer = m.buffers.of("week", day);
  const live = (id: Id): boolean => !!m.get(id) && !m.get(id)?.deleted;
  const queued = !!buffer && live(buffer) && m.members(buffer).length > 0;
  return now >= evening && !queued;
}
