// The Plan at Today, in time: the day laid out as the phone lays it out ($shared/daytime.ts,
// $shared/dayrows.ts), so the Plan shows what the phone's list does: each row's times, in time
// order, what a time runs into in amber; and the day as a budget ($shared/working.ts): what's planned against what's left
// of the day, beside the Plan's heading, and above a time with more planned before it than there's
// time for, in amber; what's running, and what's left of a row worked on. Today and later days; a
// day gone by is a record and reads as one (plantext.ts).
import { dayOf, type DayItem } from "$shared/plan";
import { budget, clock, duration, laidOut, type DayRow, type Laid, type Part } from "$shared/daytime";
import { dayRows, minuteOn } from "$shared/dayrows";
import { credits, isRunning, leftOf, overOf, type Budget } from "$shared/working";
import type { Id, Model } from "$shared/model";
import type { Detail } from "./plantext";
import { isRow, type Line } from "./lines";
import { withHappened } from "./happened";
import type { RootLayout, RootMark } from "./rootlayout";

export interface DayInTime {
  day: string;
  laid: Laid;
  parts: Part[];
  now: number;
  budget: Budget;
  /** What each row's been credited while it ran (working.ts). */
  credit: ReadonlyMap<Id, number>;
}

/** The day laid out at the time it is (a later day: from its start). */
export function dayInTime(m: Model, day: string, nowMs: number): DayInTime {
  const now = minuteOn(new Date(nowMs).toISOString(), day);
  const { rows, parts } = dayRows(m, day, now, dayOf(nowMs) > day);
  const laid = laidOut(rows, now, parts);
  return { day, laid, parts, now, budget: budget(rows, now, parts), credit: credits(rows, now) };
}

/** Beside the Plan's heading: "6h planned, 4h of the day left", amber when that's more. */
export function budgetNote(t: DayInTime): Detail | undefined {
  const { planned, left } = t.budget;
  if (planned === 0) return undefined;
  const day = left > 0 ? `${duration(left)} of the day left` : "none of the day left";
  return { text: `${duration(planned)} planned, ${day}`, warn: planned > left };
}

/** The plan in the order on screen (time order); what's skipped, after. */
export function inTime(plan: readonly DayItem[], t: DayInTime): DayItem[] {
  const byEntry = new Map(plan.map((i) => [i.entry, i]));
  const seen = new Set<Id>();
  const out: DayItem[] = [];
  for (const r of t.laid.order) {
    const item = byEntry.get(r.partOf ?? r.id);
    if (!item || seen.has(item.entry)) continue;
    seen.add(item.entry);
    out.push(item);
  }
  return [...out, ...plan.filter((i) => !seen.has(i.entry))];
}

const rowsOf = (entry: Id, t: DayInTime): DayRow[] => t.laid.order.filter((r) => (r.partOf ?? r.id) === entry);

/** Done: marked so, or time for an app whose time has passed. */
export function doneIn(item: DayItem, t: DayInTime): boolean {
  if (item.outcome === "done") return true;
  const rows = rowsOf(item.entry, t);
  return !!item.app && rows.length > 0 && rows.every((r) => t.laid.slots.get(r.id)?.status === "done");
}

/** How a row reads, beside it: a break's app (when its words are its why), a time it's fixed at,
 *  the part of the day it waits for, how long it is (`fill`, a limit filling with focus, in its
 *  place), and a time that passed. Not where a flexible row would start: that's only where it
 *  lands if you start now, and moves with the clock; the order says what comes when. */
export function timesOf(entry: Id, t: DayInTime, fill?: Detail): Detail[] {
  const rows = rowsOf(entry, t);
  const first = rows[0];
  if (!first) return [];
  const passed = rows.some((r) => t.laid.slots.get(r.id)?.status === "muted");
  return [
    ...whenOf(first),
    ...lengthOf(rows, t, fill),
    ...(passed ? [{ text: "passed", title: "its time passed, not done" }] : []),
  ];
}

/** What it runs into (M3: a pin, the end of its part of the day, the day's end, midnight), each on a
 *  line of its own under it, in amber. */
export function clashesOf(entry: Id, t: DayInTime): string[] {
  return rowsOf(entry, t).flatMap((r) => t.laid.slots.get(r.id)?.clash ?? []);
}

/** Its time, else the part of the day it waits for. (A break's app and why are its line's own:
 *  BreakLine.svelte.) */
function whenOf(r: DayRow): Detail[] {
  if (r.pin !== undefined) return [{ text: clock(r.pin) }];
  return r.window ? [{ text: r.window.label }] : [];
}

/** How long (all its parts), or how far a limit has filled; worked on, what's left of it, and
 *  whether it's running; nothing once it's done. */
function lengthOf(rows: readonly DayRow[], t: DayInTime, fill: Detail | undefined): Detail[] {
  const first = rows[0];
  const length = rows.reduce((n, r) => n + r.length, 0);
  if (!first || first.done !== undefined) return [];
  if (first.ran || first.estimate) return workOf(first, length, t);
  if (fill) return [fill];
  return length > 0 ? [{ text: duration(length) }] : [];
}

/** "running", "1h left (of 4h)", "20m over (of 4h)": what's left is said or run, never just
 *  measured (working.ts). */
function workOf(r: DayRow, length: number, t: DayInTime): Detail[] {
  const running = isRunning(r, t.now) ? [{ text: "running" }] : [];
  // Nothing to count against (no length, nothing said of what's left): running, no more.
  if (length === 0 && !r.estimate) return running;
  const left = leftOf(r, t.credit);
  const over = overOf(r, t.credit);
  const of = length > 0 ? ` (of ${duration(length)})` : "";
  const text = over > 0 ? `${duration(over)} over${of}` : `${left > 0 ? duration(left) : "nothing"} left${of}`;
  return [...running, { text, warn: over > 0 }];
}

/** Above a time still ahead with more planned before it than there's time for (W5), in amber:
 *  "Before Lunch: 3h planned, 1h until 12:00". */
function beforeOf(t: DayInTime): Map<Id, string> {
  const out = new Map<Id, string>();
  for (const b of t.budget.over) {
    const r = t.laid.order.find((x) => x.id === b.id);
    if (r?.pin === undefined) continue;
    const until = `${duration(b.until)} until ${clock(r.pin)}`;
    out.set(r.partOf ?? r.id, `Before ${r.title}: ${duration(b.planned)} planned, ${until}`);
  }
  return out;
}

/** Where the choosing line goes: after the Plan and Time to start, before what follows them. */
function choosingAt(rows: Line[], layout: RootLayout): RootLayout {
  const last = rows.findLastIndex((r) => r.depth === 0 && (r.section === "plan" || r.section === "starting"));
  const mark = { key: "choose", choose: true } as const;
  if (last < 0) return layout;
  // (After what the Plan's own marks say there: that it's empty, or all done.)
  if (last + 1 >= rows.length) return { ...layout, after: [...layout.after, mark] };
  const before = new Map(layout.before);
  before.set(last + 1, [...(before.get(last + 1) ?? []), mark]);
  return { ...layout, before };
}

/** A section's add line, at its end (in place of saying it's empty), unless it's folded: the
 *  week's aims, and the Plan. */
function addAt(rows: Line[], layout: RootLayout, section: "week" | "plan"): RootLayout {
  const last = rows.findLastIndex((r) => r.section === section);
  if (last < 0 || rows.some((r) => r.section === section && "heading" in r && r.folded)) return layout;
  const mark: RootMark = { key: `add:${section}`, add: section === "plan" ? "day" : "week" };
  const notEmpty = (m: RootMark): boolean => !("empty" in m && m.empty === section);
  const before = new Map([...layout.before].map(([i, ms]) => [i, ms.filter(notEmpty)]));
  const after = layout.after.filter(notEmpty);
  if (last + 1 >= rows.length) return { before, after: [mark, ...after] };
  before.set(last + 1, [mark, ...(before.get(last + 1) ?? [])]);
  return { before, after };
}

/** The Plan's marks added to Today's (rootlayout.ts): before a row, too much planned before its
 *  time; at the Plan's end, its add line; and after the Plan, the choosing line. (No headings for the parts of the day, nor a line
 *  for now: the user's Today, B.) */
export function withPlanMarks(layout: RootLayout, rows: Line[], t: DayInTime | undefined): RootLayout {
  if (!t) return layout;
  const over = beforeOf(t);
  const added = addAt(rows, addAt(rows, layout, "week"), "plan");
  const before = new Map(choosingAt(rows, added).before);
  rows.forEach((r, i) => {
    if (!isRow(r) || r.depth !== 0 || r.section !== "plan") return;
    const too = over.get(r.entry.id);
    if (too) before.set(i, [...(before.get(i) ?? []), { key: `over:${r.entry.id}`, over: too }]);
  });
  return withHappened({ ...choosingAt(rows, added), before }, rows, t);
}
