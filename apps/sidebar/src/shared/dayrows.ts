// A day's rows as the phone has them (DayFromLog in day-proto), from the log: its plan in order
// (arrange, then what's planned since, a time put where it goes), each row an entry on it, where
// the parts of the day start (divide), worked out here, never stored. The times are daytime.ts's.
import type { Id } from "./events";
import type { Model } from "./model";
import { titleOf } from "./titles";
import { dayOf, planFor, type DayItem } from "./plan";
import { indexForTime, MIDNIGHT, minuteOf, type DayRow, type Part, type Window } from "./daytime";
import { closedAt } from "./working";
import { counted, stretchesIn, type Piece } from "./counted";
import type { Division } from "./arrange";

const PART_NAMES = ["morning", "afternoon", "evening"] as const;

/** Where the parts start (each ends where the next starts; the last where the day ends). */
function partsOf(d: Division): Part[] {
  const starts = [d.morning, d.afternoon, d.evening].map(minuteOf);
  const parts: Part[] = PART_NAMES.map((label, i) => ({ label, from: starts[i], to: starts[i + 1] }));
  const last = parts[parts.length - 1];
  if (last) last.to = minuteOf(d.end);
  return parts;
}

/** A part of the day by name, or "after 14:00". */
function windowOf(part: string | undefined, parts: readonly Part[]): Window | undefined {
  if (!part) return undefined;
  const p = parts.find((x) => x.label === part);
  if (p)
    return {
      ...(p.from === undefined ? {} : { from: p.from }),
      ...(p.to === undefined ? {} : { to: p.to }),
      label: part,
    };
  const from = part.startsWith("after ") ? minuteOf(part.slice(6)) : undefined;
  return from === undefined ? undefined : { from, label: part };
}

/** A moment as a minute of `day` (before the day: its start; after it, or past midnight, its end). */
export function minuteOn(iso: string, day: string): number {
  const t = new Date(iso);
  const d = dayOf(t);
  if (d < day) return 0;
  if (d > day || t.getHours() < 4) return MIDNIGHT - 1;
  return t.getHours() * 60 + t.getMinutes();
}

/** When it's planned: a time, a part of the day. */
function timingOf(item: DayItem, parts: readonly Part[]): Pick<DayRow, "pin" | "window"> {
  const pin = item.at === undefined ? undefined : minuteOf(item.at);
  const window = windowOf(item.part, parts);
  return { ...(pin === undefined ? {} : { pin }), ...(window ? { window } : {}) };
}

/** Done: when (as said, else when it was said), and whether ahead of its time. */
function doneOf(item: DayItem, day: string): Pick<DayRow, "done" | "early"> {
  const said = item.doneAt === undefined ? undefined : minuteOf(item.doneAt);
  return { done: said ?? minuteOn(item.markedAt ?? "", day), ...(item.early ? { early: true } : {}) };
}

/** An item on the plan as a row: its entry's words, as long as planned, when, in which part, done. */
/** The day a row is on: which, where its parts start, and where attention was counted on it
 *  (counted.ts; once for the whole day). */
interface On {
  day: string;
  parts: readonly Part[];
  pieces: readonly Piece[];
}

function rowOf(m: Model, item: DayItem, on: On): DayRow {
  const { day, parts } = on;
  const e = m.get(item.entry);
  const r: DayRow = {
    id: item.entry,
    title: titleOf(e),
    length: item.limit ?? 0,
    ...timingOf(item, parts),
    ...(item.with ? { with: item.with } : {}),
  };
  if (item.outcome === "done") Object.assign(r, doneOf(item, day));
  return Object.assign(r, workOf(m, item.entry, r.done, on));
}

/** Worked on that day (working.ts): what's done stopped when it was done. */
function workOf(m: Model, entry: Id, done: number | undefined, { day, pieces }: On): Pick<DayRow, "ran" | "estimate"> {
  const ran = closedAt(stretchesIn(pieces, entry), done);
  const estimate = m.works.estimateOn(day, entry);
  return { ...(ran.length > 0 ? { ran } : {}), ...(estimate ? { estimate } : {}) };
}

/** A day's rows, as the phone lays them out from the log, and where its parts start (`over`: the day
 *  has ended, W8). */
export function dayRows(m: Model, day: string, now: number, over = false): { rows: DayRow[]; parts: Part[] } {
  const parts = partsOf(m.arrangement.divisionOn(day));
  const arranged = new Set(m.arrangement.orderOf(day) ?? []);
  const rows: DayRow[] = [];
  const on: On = { day, parts, pieces: counted(m, day, over) };
  for (const item of planFor(m, day)) {
    if (item.outcome === "skipped") continue;
    const r = rowOf(m, item, on);
    // Planned since it was arranged: where its time puts it, else at the end.
    if (!arranged.has(r.id) && r.pin !== undefined) rows.splice(indexForTime(rows, now, parts, r.pin), 0, r);
    else rows.push(r);
  }
  return { rows, parts };
}
