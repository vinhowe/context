// Today's log as a timeline (the user's Today, B): what's done of the plan, and time for an app
// that's over, between the log's lines where they happened ("Breakfast, done 9:40"; "Instagram,
// 15m"). Not lines: j/k pass over them. Only where the log shows (folded, it shows nothing).
import { minuteOn } from "$shared/dayrows";
import type { DayInTime } from "./dayplan";
import { isRow, type Line } from "./lines";
import type { Happened, RootLayout, RootMark } from "./rootlayout";

/** When a line of the log is about, in minutes into the day: an entry, when it was written; a
 *  task's line, when its stretch began. */
function minuteOf(l: Line, day: string): number | undefined {
  if (l.depth !== 0 || l.section !== "log") return undefined;
  if (isRow(l)) return minuteOn(l.entry.createdAt, day);
  const from = "task" in l ? l.task.from : "tasks" in l ? l.tasks.marks[0]?.from : undefined;
  return from === undefined ? undefined : minuteOn(new Date(from).toISOString(), day);
}

/** What's happened today, when (rows split around a break, once, as their whole). */
function happenedIn(t: DayInTime): Happened[] {
  return t.laid.order
    .filter((r) => r.done !== undefined && r.partOf === undefined)
    .map((r) => ({ title: r.title, minute: r.done ?? 0, ...(r.app ? { app: r.app, length: r.length } : {}) }))
    .sort((a, b) => a.minute - b.minute);
}

export function withHappened(layout: RootLayout, rows: Line[], t: DayInTime): RootLayout {
  const times = rows.map((r) => minuteOf(r, t.day));
  const last = times.findLastIndex((m) => m !== undefined);
  if (last < 0) return layout;
  const before = new Map(layout.before);
  const after: RootMark[] = [];
  for (const h of happenedIn(t)) {
    const mark: RootMark = { key: `happened:${h.title}:${String(h.minute)}`, happened: h };
    const at = times.findIndex((m) => m !== undefined && m > h.minute);
    const i = at >= 0 ? at : last + 1;
    if (i >= rows.length) after.push(mark);
    else before.set(i, [...(before.get(i) ?? []), mark]);
  }
  return { before, after: [...layout.after, ...after] };
}
