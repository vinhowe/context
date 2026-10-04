// The log as an outline, worked out from the model: rows, focus marks and where headings go.
// Rows are the view's entries, with any opened folds' contents inlined beneath them. A row's
// key is its path of ids, so the same thread can be open in two places independently.
import { isThread, type Entry, type Id, type Model, type Visit } from "$shared/model";
import { dayKey } from "./time";

export interface Row {
  key: string;
  entry: Entry;
  depth: number;
  context: Id | null;
  thread: boolean;
  expanded: boolean;
}

/** Time spent in the thread, shown among its entries (`day`: it starts a new day). */
export interface Mark {
  key: string;
  span: Visit;
  day?: string;
}

export interface Layout {
  /** Marks shown before a top-level row, by row index. */
  before: Map<number, Mark[]>;
  after: Mark[];
  /** Top-level rows that start a new day. */
  rowDay: Set<number>;
}

/** The thread's entries (`current`), or at All threads `top` plus entries in no thread, with
 *  the `expanded` folds opened. */
export function buildRows(model: Model, current: Entry | undefined, top: Entry[], expanded: string[]): Row[] {
  const open = new Set(expanded);
  const out: Row[] = [];
  const add = (entries: Entry[], depth: number, context: Id | null, path: string): void => {
    for (const e of entries) {
      const thread = isThread(e);
      const key = `${path}/${e.id}`;
      // Containment can loop; never open a thread inside itself.
      const isOpen = thread && open.has(key) && !path.split("/").includes(e.id);
      out.push({ key, entry: e, depth, context, thread, expanded: thread ? isOpen : open.has(key) });
      if (isOpen) add(model.members(e.id), depth + 1, e.id, key);
    }
  };
  if (current) add(model.members(current.id), 0, current.id, current.id);
  else add([...top, ...model.unfiled()], 0, null, "");
  return out;
}

/** Time spent in the thread shows in its log, placed among the entries by when it started, so
 *  focus isn't state you can't see. These marks aren't rows: j/k pass over them. */
export function buildLayout(spans: Visit[], rows: Row[]): Layout {
  const before = new Map<number, Mark[]>();
  const after: Mark[] = [];
  const rowDay = new Set<number>();
  let k = 0;
  let lastDay = "";
  const take = (until: string | null, into: Mark[]): void => {
    for (let s = spans[k]; s && (until === null || s.start <= until); s = spans[++k]) {
      const d = dayKey(s.start);
      into.push({ key: `focus:${s.start}`, span: s, day: d !== lastDay ? s.start : undefined });
      lastDay = d;
    }
  };
  rows.forEach((r, i) => {
    if (r.depth > 0) return;
    const marks: Mark[] = [];
    take(r.entry.createdAt, marks);
    if (marks.length) before.set(i, marks);
    const d = dayKey(r.entry.createdAt);
    if (d !== lastDay) rowDay.add(i);
    lastDay = d;
  });
  take(null, after);
  return { before, after, rowDay };
}

/** The nearest top-level row above row i. */
function topAbove(rows: Row[], i: number): Row | undefined {
  for (let j = i - 1; j >= 0; j--) {
    const r = rows[j];
    if (r?.depth === 0) return r;
  }
  return undefined;
}

/** At All threads: the first thread row, and the first loose entry, start their sections. */
export function sectionStart(rows: Row[], i: number): boolean {
  const r = rows[i];
  if (!r) return false;
  return topAbove(rows, i)?.thread !== r.thread; // (the very first row starts one too)
}

/** At All threads, a day heading before a loose entry when the day changes. Thread rows (ordered
 *  by activity) get none; the loose entries after them start a new run. */
export function rootDayBreak(rows: Row[], i: number): boolean {
  const r = rows[i];
  if (!r || r.depth > 0 || r.thread) return false;
  const prev = topAbove(rows, i);
  return !prev || prev.thread || dayKey(prev.entry.createdAt) !== dayKey(r.entry.createdAt);
}

/** Open folds plus more keys, each once. */
export const withKeys = (expanded: string[], keys: string[]): string[] => [...new Set([...expanded, ...keys])];

/** An open fold with nothing in it (rows only exist for entries, so say so explicitly). */
export function openAndEmpty(rows: Row[], i: number): boolean {
  const r = rows[i];
  return !!r?.thread && r.expanded && rows[i + 1]?.depth !== r.depth + 1;
}
