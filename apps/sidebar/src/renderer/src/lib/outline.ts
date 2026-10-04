// The log as an outline, worked out from the model: rows, focus marks and where headings go.
// Rows are the view's entries, with any opened folds' contents inlined beneath them. A row's
// key is its path of ids, so the same thread can be open in two places independently (and a
// row at Today keeps its key when it moves from one section to another).
import { isThread, type Entry, type Id, type Model, type Visit } from "$shared/model";
import { dayKey } from "./time";

/** The sections about the day, whose rows show how it's going. */
export type DaySection = "carried" | "plan" | "also" | "suggested";
/** Today's sections, in the order they're shown (any day shows some of them). */
export type Section = DaySection | "threads" | "unfiled";
const SECTIONS: Section[] = ["carried", "plan", "also", "suggested", "threads", "unfiled"];
const DAY_SECTIONS = new Set<Section | null>(["carried", "plan", "also", "suggested"]);

export const SECTION_NAMES: Record<Section, string> = {
  carried: "From yesterday",
  plan: "Plan",
  also: "Also",
  suggested: "Suggested",
  threads: "Threads",
  unfiled: "No thread",
};

export const isDaySection = (s: Section | null): s is DaySection => DAY_SECTIONS.has(s);
/** Rows that ask for something: settle, do, or decide on. (Also is a record of what you did.) */
const asks = (s: Section | null): boolean => isDaySection(s) && s !== "also";

/** At Today, one section's entries. */
export interface TopSection {
  section: Section;
  entries: Entry[];
}

export interface Row {
  key: string;
  entry: Entry;
  depth: number;
  context: Id | null;
  thread: boolean;
  expanded: boolean;
  /** At Today, the section it's in (rows in an open fold are in their top row's). */
  section: Section | null;
}

/** Time spent in the thread, shown among its entries (`day`: it starts a new day; `time`: it
 *  starts a sitting, so it says when). */
export interface Mark {
  key: string;
  span: Visit;
  day?: string;
  time: boolean;
}

export interface Layout {
  /** Marks shown before a top-level row, by row index. */
  before: Map<number, Mark[]>;
  after: Mark[];
  /** Top-level rows that start a new day. */
  rowDay: Set<number>;
  /** Top-level entries that start a sitting: their time is shown above them (in the day heading,
   *  if they start a day). */
  rowTime: Set<number>;
}

/** A gap this long starts a new sitting (the away rule's 30 minutes). Times show only where a
 *  sitting or a day starts; within one, the order says enough, and the selected row says when. */
const SITTING_GAP = 30 * 60_000;
/** Whether `at` comes a sitting's gap after `last` (ms; -Infinity: nothing yet, Infinity: a visit
 *  still going). */
const gapBefore = (last: number, at: string): boolean => Date.parse(at) - last >= SITTING_GAP;

/** The thread's entries (`current`), or at Today each of the `top` sections' entries, with the
 *  `expanded` folds opened. */
export function buildRows(model: Model, current: Entry | undefined, top: TopSection[], expanded: string[]): Row[] {
  const open = new Set(expanded);
  const out: Row[] = [];
  let section: Section | null = null;
  const add = (entries: Entry[], depth: number, context: Id | null, path: string): void => {
    for (const e of entries) {
      const thread = isThread(e);
      const key = `${path}/${e.id}`;
      // Containment can loop; never open a thread inside itself.
      const isOpen = thread && open.has(key) && !path.split("/").includes(e.id);
      out.push({ key, entry: e, depth, context, thread, expanded: thread ? isOpen : open.has(key), section });
      if (isOpen) add(model.members(e.id), depth + 1, e.id, key);
    }
  };
  if (current) add(model.members(current.id), 0, current.id, current.id);
  else
    for (const s of top) {
      section = s.section;
      add(s.entries, 0, null, "");
    }
  return out;
}

/** The rows under top-level rows that `keep` keeps: what's open beneath a row goes with it. */
export function keepTop(rows: Row[], keep: (r: Row) => boolean): Row[] {
  const out: Row[] = [];
  let shown = true;
  for (const r of rows) {
    if (r.depth === 0) shown = keep(r);
    if (shown) out.push(r);
  }
  return out;
}

/** Row `key` of `all` isn't among the `shown` ones: the nearest shown row after it, else before
 *  it (null: none, or it isn't a row at all). */
export function nearestShown(all: Row[], shown: Row[], key: string): string | null {
  const keys = new Set(shown.map((r) => r.key));
  const isShown = (r: Row): boolean => keys.has(r.key);
  const i = all.findIndex((r) => r.key === key);
  if (i < 0) return null;
  return (all.slice(i + 1).find(isShown) ?? all.slice(0, i).findLast(isShown))?.key ?? null;
}

/** Time spent in the thread shows in its log, placed among the entries by when it started, so
 *  focus isn't state you can't see. These marks aren't rows: j/k pass over them. */
export function buildLayout(spans: Visit[], rows: Row[]): Layout {
  const before = new Map<number, Mark[]>();
  const after: Mark[] = [];
  const rowDay = new Set<number>();
  const rowTime = new Set<number>();
  let k = 0;
  let lastDay = "";
  // When the last thing shown happened (a visit: when it ended).
  let last = -Infinity;
  const take = (until: string | null, into: Mark[]): void => {
    for (let s = spans[k]; s && (until === null || s.start <= until); s = spans[++k]) {
      const d = dayKey(s.start);
      const day = d !== lastDay;
      into.push({
        key: `focus:${s.start}`,
        span: s,
        day: day ? s.start : undefined,
        time: day || gapBefore(last, s.start),
      });
      lastDay = d;
      last = Math.max(last, s.end ? Date.parse(s.end) : Infinity);
    }
  };
  rows.forEach((r, i) => {
    if (r.depth > 0) return;
    const marks: Mark[] = [];
    take(r.entry.createdAt, marks);
    if (marks.length) before.set(i, marks);
    const d = dayKey(r.entry.createdAt);
    const day = d !== lastDay;
    if (day) rowDay.add(i);
    lastDay = d;
    // A thread row sits where the thread was made, which isn't something done here.
    if (r.thread) return;
    if (day || gapBefore(last, r.entry.createdAt)) rowTime.add(i);
    last = Math.max(last, Date.parse(r.entry.createdAt));
  });
  take(null, after);
  return { before, after, rowDay, rowTime };
}

/** The nearest top-level row above row i. */
function topAbove(rows: Row[], i: number): Row | undefined {
  for (let j = i - 1; j >= 0; j--) {
    const r = rows[j];
    if (r?.depth === 0) return r;
  }
  return undefined;
}

/** What sits between Today's rows: a heading where each section starts, and at the end of a
 *  section, how many of its entries are waiting for later days (nothing is hidden without
 *  saying so). A section with only those still gets both. Not rows: j/k pass over them. */
export type RootMark = { key: string; heading: Section } | { key: string; waiting: number };

export interface RootLayout {
  /** Marks shown before a row, by row index. */
  before: Map<number, RootMark[]>;
  after: RootMark[];
}

export function buildRootLayout(rows: Row[], waiting: Partial<Record<Section, number>>): RootLayout {
  const starts = new Map<Section, number>();
  rows.forEach((r, i) => {
    if (r.depth === 0 && r.section && !starts.has(r.section)) starts.set(r.section, i);
  });
  const before = new Map<number, RootMark[]>();
  let pending: RootMark[] = [];
  for (const s of SECTIONS) {
    const start = starts.get(s);
    const n = waiting[s] ?? 0;
    const heading: RootMark = { key: `heading:${s}`, heading: s };
    const line: RootMark[] = n ? [{ key: `waiting:${s}`, waiting: n }] : [];
    if (start === undefined) {
      if (n) pending.push(heading, ...line);
      continue;
    }
    before.set(start, [...pending, heading]);
    pending = line;
  }
  return { before, after: pending };
}

/** Arriving at a day: the first row that asks for something (carried over, planned or
 *  suggested), else the newest row; on a day that's only a record, its first row. */
export function arrivalKey(rows: Row[]): string | null {
  const last = rows.at(-1);
  const asking = rows.find((r) => r.depth === 0 && asks(r.section));
  return (asking ?? (last && isDaySection(last.section) ? rows[0] : last))?.key ?? null;
}

/** At Today, a day heading before an entry in no thread when the day changes. Only there: the
 *  other sections aren't in the order things were written. */
export function rootDayBreak(rows: Row[], i: number): boolean {
  const r = rows[i];
  if (r?.depth !== 0 || r.section !== "unfiled") return false;
  const prev = topAbove(rows, i);
  return prev?.section !== "unfiled" || dayKey(prev.entry.createdAt) !== dayKey(r.entry.createdAt);
}

/** At Today, a time above an entry in no thread where a sitting starts: a new day, or a gap. */
export function rootTimeBreak(rows: Row[], i: number): boolean {
  const r = rows[i];
  if (r?.depth !== 0 || r.section !== "unfiled") return false;
  const prev = topAbove(rows, i);
  return !prev || rootDayBreak(rows, i) || gapBefore(Date.parse(prev.entry.createdAt), r.entry.createdAt);
}

/** Open folds plus more keys, each once. */
export const withKeys = (expanded: string[], keys: string[]): string[] => [...new Set([...expanded, ...keys])];

/** An open fold with nothing in it (rows only exist for entries, so say so explicitly). */
export function openAndEmpty(rows: Row[], i: number): boolean {
  const r = rows[i];
  return !!r?.thread && r.expanded && rows[i + 1]?.depth !== r.depth + 1;
}
