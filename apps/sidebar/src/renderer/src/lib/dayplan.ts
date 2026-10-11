// The Plan at Today, in time: the day laid out as the phone lays it out ($shared/daytime.ts,
// $shared/dayrows.ts), so the Plan shows what the phone's list does: each row's times, in time
// order, what runs into what in amber, where the day moves into the afternoon or evening, and
// where now is. Today and later days; a day gone by is a record and reads as one (plantext.ts).
import type { DayItem } from "$shared/plan";
import { clock, duration, laidOut, type DayRow, type Laid, type Part } from "$shared/daytime";
import { dayRows, minuteOn } from "$shared/dayrows";
import type { Id, Model } from "$shared/model";
import type { Detail } from "./plantext";
import { isRow, type Line } from "./lines";
import type { RootLayout, RootMark } from "./outline";

export interface DayInTime {
  laid: Laid;
  parts: Part[];
  now: number;
}

/** The day laid out at the time it is (a later day: from its start). */
export function dayInTime(m: Model, day: string, nowMs: number): DayInTime {
  const now = minuteOn(new Date(nowMs).toISOString(), day);
  const { rows, parts } = dayRows(m, day, now);
  return { laid: laidOut(rows, now, parts), parts, now };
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
    ...lengthOf(rows, fill),
    ...(passed ? [{ text: "passed", title: "its time passed, not done" }] : []),
  ];
}

/** What it runs into (M3: a pin, the end of its part of the day, the day's end, midnight), each on a
 *  line of its own under it, in amber. */
export function clashesOf(entry: Id, t: DayInTime): string[] {
  return rowsOf(entry, t).flatMap((r) => t.laid.slots.get(r.id)?.clash ?? []);
}

/** A break's app, then its time, else the part of the day it waits for. */
function whenOf(r: DayRow): Detail[] {
  const out: Detail[] = [];
  if (r.app && r.why) out.push({ text: r.title });
  if (r.pin !== undefined) out.push({ text: clock(r.pin) });
  else if (r.window) out.push({ text: r.window.label });
  return out;
}

/** How long (all its parts), or how far a limit has filled; nothing once it's done. */
function lengthOf(rows: readonly DayRow[], fill: Detail | undefined): Detail[] {
  const length = rows.reduce((n, r) => n + r.length, 0);
  if (rows[0]?.done !== undefined) return [];
  if (fill) return [fill];
  return length > 0 ? [{ text: duration(length) }] : [];
}

/** What goes above each row: where the day moves into another part (what's left only), and the
 *  line where now is (above what's under way or next). */
function aboveOf(t: DayInTime): Map<Id, { part?: string; now?: boolean }> {
  const out = new Map<Id, { part?: string; now?: boolean }>();
  const left = t.laid.order.flatMap((r) => {
    const s = t.laid.slots.get(r.id);
    return s && s.status !== "done" && s.status !== "muted" ? [{ id: r.partOf ?? r.id, start: s.start }] : [];
  });
  let part: string | undefined;
  left.forEach(({ id, start }, i) => {
    const here = start === undefined ? "doesn't fit today" : partAt(start, t.parts);
    const above = out.get(id) ?? (i === 0 ? { now: true } : {});
    if (here !== part) above.part = part = here;
    if (!out.has(id)) out.set(id, above);
  });
  return out;
}

/** The Plan's marks added to Today's (outline.ts buildRootLayout): before a row, a heading where the
 *  day moves into another part, then the line where now is. */
export function withPlanMarks(layout: RootLayout, rows: Line[], t: DayInTime | undefined): RootLayout {
  if (!t) return layout;
  const above = aboveOf(t);
  const before = new Map(layout.before);
  rows.forEach((r, i) => {
    const a = isRow(r) && r.depth === 0 && r.section === "plan" ? above.get(r.entry.id) : undefined;
    if (!a || !isRow(r)) return;
    const marks: RootMark[] = [];
    if (a.part) marks.push({ key: `part:${r.entry.id}`, part: a.part });
    if (a.now) marks.push({ key: "now", now: true });
    before.set(i, [...(before.get(i) ?? []), ...marks]);
  });
  return { ...layout, before };
}

/** The part of the day a moment is in (before the day starts, the first; after it ends, "after
 *  the day"). */
function partAt(m: number, parts: readonly Part[]): string {
  const p = parts.find((x) => (x.from ?? -1) <= m && m < (x.to ?? Infinity));
  if (p) return p.label;
  return m < (parts[0]?.from ?? 0) ? (parts[0]?.label ?? "morning") : "after the day";
}
