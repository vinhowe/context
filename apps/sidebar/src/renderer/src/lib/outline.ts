// The log as an outline, worked out from the model: rows and where headings go.
// Rows are the view's entries, with any opened folds' contents inlined beneath them. A row's
// key is its path of ids, so the same thread can be open in two places independently (and a
// row at Today keeps its key when it moves from one section to another). At Today, By area is
// the structure, whole: every area, whatever shows above it too, keyed apart (`areas/…`); its
// folds hold the threads inside an area (areas.ts), and its quiet areas sit behind one line that
// opens like a fold.
import { isGroup, isRow, type CrossPost, type Line } from "./lines";

export { isGroup, isRow, type GroupLine, type Line } from "./lines";
import { isThread, type Entry, type Id, type Model } from "$shared/model";
import { refsIn } from "$shared/refs";
import type { Areas } from "./areas";
import { dayKey } from "./time";

import { isDaySection, PIN_GROUPS, type Section } from "./sectionnames";
export {
  isDaySection,
  isDirectorySection,
  isPinSection,
  SECTIONS,
  type DaySection,
  type PinGroup,
  type Section,
} from "./sectionnames";

/** How far a row sits in per level: its bullet (12px) and the gap after it, so a child's bullet sits
 *  under its parent's text, as in an outliner. */
export const INDENT = 16;

/** zM: the open folds left once everything open under `rows`' top-level rows is closed. (A
 *  top-level row's key is its first two parts: `/entry` at Today, `thread/entry` in a thread or
 *  the pins view.) */
export function closedUnder(rows: Line[], expanded: string[]): string[] {
  const tops = new Set(rows.filter((r) => r.depth === 0).map((r) => r.key));
  return expanded.filter((k) => !tops.has(k.split("/").slice(0, 2).join("/")));
}

/** Open folds plus more keys, each once. */
export const withKeys = (expanded: string[], keys: string[]): string[] => [...new Set([...expanded, ...keys])];

/** Sections not in the order things were written, so arriving starts at the top: a day gone by
 *  (it has only the day's sections), the pins view, and the largest-threads list. */
const fromTop = (s: Section | null): boolean => isDaySection(s) || PIN_GROUPS.has(s) || s === "largest";

/** At Today (or in the pins view), one section's entries. Pins show as filed in their thread:
 *  `threads[i]` is the one `entries[i]` is pinned in. Recent and By area know the structure
 *  (`areas`): Recent's rows show the areas they're in, and By area's folds hold threads; its
 *  `quiet` areas sit behind one line. */
export interface TopSection {
  section: Section;
  entries: Entry[];
  threads?: (Id | null)[];
  areas?: Areas;
  quiet?: Entry[];
  /** Recent: the threads shown under each thread (recency.ts nestRecent). */
  under?: ReadonlyMap<Id, readonly Entry[]>;
}

export interface Row {
  key: string;
  entry: Entry;
  depth: number;
  /** Visual indentation column (model depth plus enclosing Glance / GroupLine offsets). */
  visualDepth: number;
  context: Id | null;
  thread: boolean;
  expanded: boolean;
  /** At Today, the section it's in (rows in an open fold are in their top row's). */
  section: Section | null;
  /** Enclosing cross-post GroupLine key, when this row sits directly under a `🔁` group header. */
  groupKey?: string;
  /** Canonical cross-post parents shown by this row's enclosing GroupLine. */
  crossPosts?: readonly CrossPost[];
  /** An open fold showing only its newest entries: how many earlier ones it leaves out. */
  earlier?: number;
  /** On a Recent row, the areas it's inside, named. */
  inAreas?: readonly Id[];
  /** In By area, the other threads it's in (it shows under each of them too). */
  mirror?: readonly Id[];
  /** True when this parent row references a hidden private entry (auto-collapsed; expands via inline peek). */
  private?: boolean;
}

/** An area's open fold is a peek: its newest threads, the rest a line saying so (going in shows
 *  all). A thread's shows all it holds, in its order, as an outliner's does. */
const FOLD_SHOWN = 10;

export interface Layout {
  /** Top-level rows that start a new day. */
  rowDay: Set<number>;
  /** Top-level entries that start a sitting: their time is shown above them (in the day heading,
   *  if they start a day). */
  rowTime: Set<number>;
}

/** A gap this long starts a new sitting (30 minutes). Times show only where a sitting or a day
 *  starts; within one, the order says enough, and the selected row says when. */
const SITTING_GAP = 30 * 60_000;
/** Whether `at` comes a sitting's gap after `last` (ms; -Infinity: nothing yet). */
const gapBefore = (last: number, at: string): boolean => Date.parse(at) - last >= SITTING_GAP;

/** By area's rows are keyed under this (an entry can show above as well), and the quiet line is
 *  its key with this word after it (no entry's id). */
const AREAS = "areas";
const QUIET = `${AREAS}/quiet`;
/** Sections whose rows are keyed under their own name: By area (an entry can show above as
 *  well), glance's (an entry can be on the day and in the week too), and the day's log. */
const KEYED_APART: Partial<Record<Section, string>> = {
  areas: AREAS,
  largest: "largest",
  month: "month",
  week: "week",
  yesterday: "yesterday",
  today: "today",
  next: "next",
  after: "after",
  log: "log",
  links: "links",
};

/** What rows are made from: the model's threads' entries, and what's out of sight (private
 *  threads and all within them, seen from outside: privacy.ts), never a row. */
export type Seen = Pick<Model, "members"> & {
  hidden?: ReadonlySet<Id>;
  /** Closed in that thread: crossed off, or (in a day's thread) done that day (daythreads.ts). */
  closed?: (thread: Id, entry: Entry) => boolean;
  /** A thread's entries in its order, if you've put it in one (threadorder.ts). */
  inOrder?: (thread: Id, entries: readonly Entry[]) => readonly Entry[];
};

/** A thread's entries, in its order. */
const entriesOf = (model: Seen, thread: Id): readonly Entry[] =>
  model.inOrder ? model.inOrder(thread, model.members(thread)) : model.members(thread);

/** The folds open (and in the thread on screen, those its threads open by default are shut in:
 *  folding.ts). */
type Open = string[] | { expanded: string[]; shut: string[]; peeked?: ReadonlySet<string> };

function referencesHiddenPrivate(entry: Entry, hidden?: ReadonlySet<Id>): boolean {
  if (!hidden?.size || !entry.text.includes("[[")) return false;
  return refsIn(entry.text).some((r) => hidden.has(r.entry));
}

/** Rows, as entries are added: at a depth, shown under a thread (`context`), keyed under `path`,
 *  in `section`, with the `open` folds opened beneath them. */
class Rows {
  readonly out: Line[] = [];
  section: Section | null = null;
  /** Recent and By area: the structure (By area's folds hold the threads inside, newest first). */
  areas: Areas | undefined;
  /** Recent: the threads shown under each thread, rather than at the top. */
  under: ReadonlyMap<Id, readonly Entry[]> | undefined;
  /** The thread on screen's rows: its threads open unless `shut` (folding.ts). */
  byDefault = false;
  private readonly model: Seen;
  private readonly open: Set<string>;
  private readonly shut: Set<string>;
  private readonly peeked: ReadonlySet<string>;

  constructor(model: Seen, open: Open) {
    const { expanded, shut, peeked } = Array.isArray(open) ? { expanded: open, shut: [], peeked: undefined } : open;
    this.model = model;
    this.open = new Set(expanded);
    this.shut = new Set(shut);
    this.peeked = peeked ?? new Set();
  }

  private get byArea(): Areas | undefined {
    return this.section === "areas" ? this.areas : undefined;
  }

  /** It opens like a thread. */
  private folds(e: Entry): boolean {
    return isThread(e);
  }

  add(entries: readonly Entry[], depth: number, context: Id | null, path: string): void {
    for (const e of this.inSight(entries)) {
      const thread = this.folds(e);
      const key = `${path}/${e.id}`;
      const privateFold = thread && referencesHiddenPrivate(e, this.model.hidden);
      const expanded = privateFold ? this.peeked.has(key) : this.opens(key, thread, path);
      const row: Row = {
        key,
        entry: e,
        depth,
        visualDepth: depth,
        context,
        thread,
        expanded,
        section: this.section,
        ...this.marks(e, context),
        ...(privateFold ? { private: true } : {}),
      };
      this.out.push(row);
      const nested = this.section === "recent" ? (this.under?.get(e.id) ?? []) : [];
      this.add(nested, depth + 1, e.id, key);
      if (thread && expanded) this.inside(row, nested);
    }
  }

  /** Is the fold at `key` open? Containment can loop: never a thread inside itself. */
  private opens(key: string, thread: boolean, path: string): boolean {
    const open = this.byDefault && thread ? !this.shut.has(key) : this.open.has(key);
    return open && !(thread && path.split("/").includes(key.slice(key.lastIndexOf("/") + 1)));
  }

  /** Less what's out of sight (private, seen from outside). Backlinks (`links`) stay through so
   *  crossposts.ts can fold them under a discreet `Thread N` GroupLine. */
  private inSight(entries: readonly Entry[]): readonly Entry[] {
    if (this.section === "links") return entries;
    return entries.filter((e) => this.model.hidden?.has(e.id) !== true);
  }

  /** Where it sits: Recent's areas, and By area's mirrors. */
  private marks(e: Entry, context: Id | null): Pick<Row, "inAreas" | "mirror"> {
    if (this.section === "recent" && !context) return { inAreas: this.areas?.areasOf(e.id) ?? [] };
    const mirror = this.byArea?.parents(e.id).filter((p) => p !== context) ?? [];
    return mirror.length ? { mirror } : {};
  }

  /** An open fold: what's in it (By area: the newest threads in it), less the threads already
   *  shown under it (Recent). */
  private inside(row: Row, nested: readonly Entry[]): void {
    const by = this.byArea;
    const all = (by ? by.inside(row.entry.id) : entriesOf(this.model, row.entry.id)).filter((e) => !nested.includes(e));
    if (by && all.length > FOLD_SHOWN) row.earlier = all.length - FOLD_SHOWN;
    this.add(by ? all.slice(0, FOLD_SHOWN) : all, row.depth + 1, row.entry.id, row.key);
  }

  /** In a thread, what's crossed off: one quiet line at the top, "3 closed", opened like a fold. */
  closed(crossed: readonly Entry[], thread: Id): void {
    if (!crossed.length) return;
    const key = `${thread}/closed`;
    const expanded = this.open.has(key);
    this.out.push({ key, depth: 0, visualDepth: 0, expanded, section: null, quiet: crossed.length, words: "closed" });
    if (expanded) this.add(crossed, 1, thread, key);
  }

  /** By area's quiet areas: one line, opened like a fold. */
  quiet(areas: readonly Entry[]): void {
    if (!areas.length || !this.section) return;
    const expanded = this.open.has(QUIET);
    this.out.push({ key: QUIET, depth: 0, visualDepth: 0, expanded, section: this.section, quiet: areas.length });
    if (expanded) this.add(areas, 1, null, QUIET);
  }
}

/** The thread's entries (`current`), then each of the `top` sections' entries (a thread's: Linked
 *  from; at Today or in the pins view, theirs), with the `expanded` folds opened. */
export function buildRows(model: Seen, current: Entry | undefined, top: TopSection[], open: Open): Line[] {
  const rows = new Rows(model, open);
  if (current) {
    const all = entriesOf(model, current.id);
    const closed = (e: Entry): boolean => model.closed?.(current.id, e) ?? e.crossed === true;
    rows.closed(all.filter(closed), current.id);
    rows.byDefault = true;
    rows.add(
      all.filter((e) => !closed(e)),
      0,
      current.id,
      current.id,
    );
    rows.byDefault = false;
  }
  for (const s of top) {
    rows.section = s.section;
    rows.areas = s.areas;
    rows.under = s.under;
    // Glance's day/week/month sections are outlines like any thread: child folds open by default.
    // Index/directory sections (Recent, By area, Pins, Log, Linked from) start closed.
    rows.byDefault = isDaySection(s.section);
    // A pin's row is its entry as filed in the thread it's pinned in. In the pins view one entry
    // can be pinned in two threads, so its key says which; at Today, each entry shows once,
    // except in By area (keyed apart), which is the structure whatever shows above.
    const keyed = PIN_GROUPS.has(s.section);
    const path = KEYED_APART[s.section] ?? "";
    s.entries.forEach((e, i) => {
      const context = s.threads?.[i] ?? null;
      rows.add([e], 0, context, keyed && context ? context : path);
    });
    rows.quiet(s.quiet ?? []);
  }
  rows.byDefault = false;
  return rows.out;
}

/** A filter's rows: each entry as filed in its thread, keyed by it (`thread/entry`, or with no
 *  thread `/entry`: so a row keeps its key when a filter comes or goes), with the `expanded` folds
 *  opened. */
export function filingRows(
  model: Seen,
  filings: readonly { entry: Entry; thread: Id | null }[],
  expanded: string[],
): Line[] {
  const rows = new Rows(model, expanded);
  for (const f of filings) rows.add([f.entry], 0, f.thread, f.thread ?? "");
  return rows.out;
}

/** Row `key` of `all` isn't among the `shown` ones: the nearest shown row after it, else before
 *  it (null: none, or it isn't a row at all). */
export function nearestShown(all: Line[], shown: Line[], key: string): string | null {
  const keys = new Set(shown.map((r) => r.key));
  const isShown = (r: Line): boolean => keys.has(r.key);
  const i = all.findIndex((r) => r.key === key);
  if (i < 0) return null;
  return (all.slice(i + 1).find(isShown) ?? all.slice(0, i).findLast(isShown))?.key ?? null;
}

/** Where a log's days and sittings start, among its top-level rows (a filter's: the days and
 *  sittings they're from). If a top-level row is immediately preceded by its GroupLine, the break
 *  attaches to that GroupLine so dividers never split a group header from its first bullet. */
export function buildLayout(rows: readonly Line[]): Layout {
  const rowDay = new Set<number>();
  const rowTime = new Set<number>();
  let lastDay = "";
  // When the last thing shown happened.
  let last = -Infinity;
  rows.forEach((r, i) => {
    if (r.depth > 0 || !isRow(r)) return;
    const prev = rows[i - 1];
    const target = isGroup(prev) && prev.key === r.groupKey ? i - 1 : i;
    const d = dayKey(r.entry.createdAt);
    const day = d !== lastDay;
    if (day) rowDay.add(target);
    lastDay = d;
    // A thread row sits where the thread was made, which isn't something done here.
    if (r.thread) return;
    const at = Date.parse(r.entry.createdAt);
    if (day || at - last >= SITTING_GAP) rowTime.add(target);
    last = Math.max(last, at);
  });
  return { rowDay, rowTime };
}

/** The nearest top-level row above row i. */
function topAbove(rows: Line[], i: number): Line | undefined {
  for (let j = i - 1; j >= 0; j--) {
    const r = rows[j];
    if (r?.depth === 0) return r;
  }
  return undefined;
}

/** Arriving where it isn't a log (the pins view, the threads view): a list read from the top, its
 *  first row; else the newest. A day is a log, as a thread is: it arrives at its newest row. */
export function arrivalKey(rows: Line[]): string | null {
  const first = rows.find(isRow);
  if (first?.section === "largest") return first.key;
  const last = rows.findLast(isRow);
  return (last && fromTop(last.section) ? first : last)?.key ?? null;
}

/** At Today, a day heading before an entry in no thread when the day changes. Only there: the
 *  other sections aren't in the order things were written. */
export function rootDayBreak(rows: Line[], i: number): boolean {
  const r = rows[i];
  if (!isRow(r) || r.depth !== 0 || r.section !== "unfiled") return false;
  const prev = topAbove(rows, i);
  return !isRow(prev) || prev.section !== "unfiled" || dayKey(prev.entry.createdAt) !== dayKey(r.entry.createdAt);
}

/** At Today, a time above an entry in no thread where a sitting starts: a new day, or a gap. */
export function rootTimeBreak(rows: Line[], i: number): boolean {
  const r = rows[i];
  if (!isRow(r) || r.depth !== 0 || r.section !== "unfiled") return false;
  const prev = topAbove(rows, i);
  return !isRow(prev) || rootDayBreak(rows, i) || gapBefore(Date.parse(prev.entry.createdAt), r.entry.createdAt);
}
