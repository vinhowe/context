// A day's rows as the phone has them (DayFromLog in day-proto), from the log: its plan in order
// (arrange, then what's planned since, a time put where it goes), each row an entry on it, where
// the parts of the day start (divide), and a task in parts around a break in it (into), worked out
// here, never stored. The times are daytime.ts's.
import type { Id } from "./events";
import type { Entry, Model } from "./model";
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

/** A break: its app, and its why. One from an earlier log (an entry) is called by the app's thread
 *  its why is filed in (else its own words). */
export function breakOf(
  m: Model,
  e: Entry | undefined,
  app: string,
  why?: string,
): Pick<DayRow, "app" | "title" | "why"> {
  if (!e) return { app, title: app, ...(why ? { why } : {}) };
  const thread = [...e.filings.keys()].map((t) => m.get(t)).find((t) => t !== undefined);
  const title = thread ? titleOf(thread) : e.text ? titleOf(e) : app;
  return { app, title, ...(e.text && e.text !== title ? { why: e.text } : {}) };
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
  if (item.app) Object.assign(r, breakOf(m, e, item.app, item.why));
  return Object.assign(r, workOf(m, item.entry, r.done, on));
}

/** A break that's started is over at its end, by itself. */
function overOf(r: DayRow, now: number): DayRow {
  if (r.app === undefined || r.done !== undefined || r.pin === undefined || r.pin + r.length > now) return r;
  return { ...r, done: r.pin + r.length };
}

/** Worked on that day (working.ts): what's done stopped when it was done. */
function workOf(m: Model, entry: Id, done: number | undefined, { day, pieces }: On): Pick<DayRow, "ran" | "estimate"> {
  const ran = closedAt(stretchesIn(pieces, entry), done);
  const estimate = m.works.estimateOn(day, entry);
  return { ...(ran.length > 0 ? { ran } : {}), ...(estimate ? { estimate } : {}) };
}

/** A task with breaks `into` it (minutes from its start), in parts around them. */
function split(rows: DayRow[], into: ReadonlyMap<Id, number>): DayRow[] {
  const out: DayRow[] = [];
  let i = 0;
  while (i < rows.length) {
    const task = rows[i];
    let j = i + 1;
    while (j < rows.length && into.has(rows[j]?.id ?? "")) j++;
    const breaks = rows.slice(i + 1, j);
    if (task) out.push(...partsAround(task, breaks, into));
    i = j;
  }
  return out;
}

function partsAround(task: DayRow, breaks: DayRow[], into: ReadonlyMap<Id, number>): DayRow[] {
  const cuts = [...new Set(breaks.map((b) => into.get(b.id) ?? 0))]
    .filter((c) => c > 0 && c < task.length)
    .sort((a, b) => a - b);
  // (A task worked on, started or said what's left of it, stays whole: working.ts.)
  const worked = task.ran !== undefined || task.estimate !== undefined;
  if (task.app !== undefined || task.done !== undefined || worked || cuts.length === 0) return [task, ...breaks];
  const out: DayRow[] = [];
  let from = 0;
  [...cuts, task.length].forEach((cut, k) => {
    const part: DayRow =
      k === 0
        ? { ...task }
        : {
            id: `${task.id}-more${k > 1 ? `-${String(k)}` : ""}`,
            title: `${task.title}, more`,
            length: 0,
            partOf: task.id,
          };
    if (k > 0 && task.window) part.window = task.window;
    part.length = cut - from;
    out.push(part, ...breaks.filter((b) => into.get(b.id) === cut));
    from = cut;
  });
  return [...out, ...breaks.filter((b) => !cuts.includes(into.get(b.id) ?? -1))];
}

/** A day's rows, as the phone lays them out from the log, and where its parts start (`over`: the day
 *  has ended, W8). */
export function dayRows(m: Model, day: string, now: number, over = false): { rows: DayRow[]; parts: Part[] } {
  const parts = partsOf(m.arrangement.divisionOn(day));
  const arranged = new Set(m.arrangement.orderOf(day) ?? []);
  const rows: DayRow[] = [];
  const into = new Map<Id, number>();
  const on: On = { day, parts, pieces: counted(m, day, over) };
  for (const item of planFor(m, day)) {
    if (item.outcome === "skipped") continue;
    const r = overOf(rowOf(m, item, on), now);
    if (item.into !== undefined) into.set(r.id, item.into);
    // Planned since it was arranged: where its time puts it, else at the end.
    if (!arranged.has(r.id) && r.pin !== undefined) rows.splice(indexForTime(rows, now, parts, r.pin), 0, r);
    else rows.push(r);
  }
  return { rows: split(rows, into), parts };
}
