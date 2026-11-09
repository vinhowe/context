// The outline's state: its rows (outline.ts), or with a filter on, the rows it finds where it
// looks (scope.ts), which folds are open, and the selection. j/k and the fold keys move through
// it; the selection follows the tail as entries arrive. (Named apart from Outline.svelte: macOS
// file names ignore case, so ./outline.svelte would find the component.)
import { withHeadings } from "./headings";
import { folds, foldedTop } from "./sections.svelte";
import { withPlanMarks } from "./dayplan";
import { MORE_STEP, withMore, type MoreSection } from "./lately";
import { taskMarks, withTasks } from "./tasklog";
import type { Id } from "$shared/model";
import { appliedAt, type Applied } from "./filters.svelte";
import { store } from "./store.svelte";
import {
  arrivalKey,
  buildLayout,
  buildRows,
  closedUnder,
  filingRows,
  isRow,
  nearestShown,
  rootDayBreak,
  rootTimeBreak,
  withKeys,
  type Line,
  type Section,
} from "./outline";
import { buildRootLayout } from "./rootlayout";
import { filingsAt, matching } from "./scope";
import { track } from "./track";
import { flash, focusRoot, ui } from "./ui.svelte";
import { view } from "./view.svelte";

class Outline {
  /** Open folds (and long entries shown in full), by row key. */
  expanded = $state<string[]>([]);
  selectedKey = $state<string | null>(null);
  /** The log's scroll box (half-page moves are measured against it). */
  log = $state<HTMLElement>();
  /** The sections on screen, the folded ones' entries left out (sections.svelte.ts). */
  folding = $derived.by(() => {
    track(store.rev);
    const top = view.current ? [] : view.pins ? view.pinGroups : view.top.sections;
    return foldedTop(top, folds.folded);
  });
  /** Every row, filter or not. */
  allRows = $derived.by(() => {
    track(store.rev);
    const built = buildRows(view.seen, view.current, this.folding.sections, this.expanded);
    if (view.current) return built;
    // At Today, the day's tasks among its log's rows (unless the log is folded); then, there and
    // in the threads and pins views, each section's heading as a line (headings.ts).
    const marks = folds.has("log") || view.over ? [] : taskMarks(store.model, view.date);
    const rows = view.over ? built : withTasks(withMore(built, view.top.rests), marks, this.expanded);
    const kept: Section[] = view.over || view.kind === "past" ? [] : ["month", "week", "plan"];
    return withHeadings(rows, { folded: this.folding.counts, kept, waiting: view.pins ? {} : view.top.waiting });
  });
  /** The filter on screen: the thread's, or Today's (none in the pins view, which is every pin). */
  applied = $derived(view.over ? undefined : appliedAt(view.current?.id ?? null));
  /** Every filing it looks through, oldest first (scope.ts). */
  scope = $derived.by(() => {
    track(store.rev);
    const a = this.applied;
    return a ? filingsAt(store.model, store.rev, a) : undefined;
  });
  /** The filings it shows. */
  found = $derived.by(() => {
    track(store.rev);
    const { applied: a, scope } = this;
    return a && scope ? matching(store.model, a.filter, scope).filter((f) => !view.hidden.has(f.entry.id)) : undefined;
  });
  /** The rows shown: with a filter, one per filing it shows, as one log (each row in its filing's
   *  thread), with what's open beneath them. */
  rows = $derived(this.found ? filingRows(view.seen, this.found, this.expanded) : this.allRows);
  topCount = $derived(this.allRows.filter((r) => isRow(r) && r.depth === 0).length);
  shownCount = $derived(this.found?.length ?? this.topCount);
  /** Time spent shows among a thread's entries, except while filtered: then it would sit among
   *  entries picked from all over (and in a pane of Context's side panel). Days and sittings are
   *  the shown rows'. */
  layout = $derived.by(() => {
    track(store.rev);
    const c = view.current;
    if (this.found) return buildLayout([], this.rows);
    // (A thread in your order isn't a timeline: no days, sittings or time spent among its rows.)
    if (!c || store.model.orders.of(c.id)) return buildLayout([], []);
    return buildLayout(ui.bare ? [] : store.model.spansIn(c.id), this.rows);
  });
  /** A log of its own (a thread's, or a filter's), not Today's sections. */
  logged = $derived(!!view.current || !!this.found);
  /** At Today: section headings, and what's waiting for later days (the pins view: its groups'
   *  headings). */
  rootLayout = $derived(
    withPlanMarks(
      buildRootLayout(
        this.logged ? [] : this.rows,
        this.logged || view.pins ? {} : view.top.waiting,
        this.logged || view.over || view.kind === "past" ? [] : ["plan"],
      ),
      this.logged ? [] : this.rows,
      this.logged ? undefined : view.day.time,
    ),
  );
  /** V: where a run of rows starts (the selected row is its other end); null: none. */
  anchor = $state<string | null>(null);
  /** The run's top-level rows, by key (empty: none, or its start isn't shown any more). */
  range = $derived.by(() => {
    const a = this.anchor === null ? -1 : this.rows.findIndex((r) => r.key === this.anchor);
    if (a < 0) return new Set<string>();
    const [from, to] = [Math.min(a, this.selIndex), Math.max(a, this.selIndex)];
    return new Set(
      this.rows
        .slice(from, to + 1)
        .filter((r) => isRow(r) && r.depth === 0)
        .map((r) => r.key),
    );
  });
  selIndex = $derived.by(() => {
    if (!this.rows.length) return -1;
    const i = this.selectedKey ? this.rows.findIndex((r) => r.key === this.selectedKey) : -1;
    if (i >= 0) return i;
    // None yet: the last line, short of Today's task lines (selecting one replays it).
    const last = this.rows.findLastIndex((r) => !("task" in r) && !("tasks" in r));
    return last >= 0 ? last : this.rows.length - 1;
  });
  /** The selected line: a row, or By area's quiet line. */
  selLine = $derived(this.rows[this.selIndex]);
  /** The selected row (none on the quiet line: it's no entry). */
  selRow = $derived(isRow(this.selLine) ? this.selLine : undefined);
  selected = $derived(this.selRow?.entry);

  /** A day heading before row i: top-level entries only, when the day changes. */
  dayBreak(i: number): boolean {
    return this.logged ? this.layout.rowDay.has(i) : rootDayBreak(this.rows, i);
  }

  /** A time before row i: top-level entries only, where a sitting starts. */
  timeBreak(i: number): boolean {
    return this.logged ? this.layout.rowTime.has(i) : rootTimeBreak(this.rows, i);
  }
}

export const outline = new Outline();

export function moveTo(i: number): void {
  const { rows } = outline;
  const r = rows[Math.max(0, Math.min(rows.length - 1, i))];
  if (r) outline.selectedKey = r.key;
}

export function move(delta: number): void {
  moveTo(outline.selIndex + delta);
}

export function halfPage(): number {
  return Math.max(1, Math.floor((outline.log?.clientHeight ?? 400) / 2 / 44));
}

export function selectEntry(id: Id): void {
  const { rows } = outline;
  const is = (x: Line): boolean => isRow(x) && x.entry.id === id;
  const r = rows.find((x) => is(x) && x.depth === 0) ?? rows.find(is);
  if (r) outline.selectedKey = r.key;
}

/** The filter the selection was last kept for. */
let keptFor: Applied | undefined;

/** The selected row hidden by the filter (or, as a filter comes, changes or goes, not among the
 *  rows at all): select the nearest one still shown in the thread's log, else where arriving
 *  lands (a log's newest row, a day's too; the pins view's first). */
export function keepShown(): void {
  const { selectedKey: key, rows, applied } = outline;
  const changed = applied !== keptFor;
  keptFor = applied;
  if (key === null || (!outline.found && !changed) || rows.some((r) => r.key === key)) return;
  const near = view.current ? nearestShown(outline.allRows, rows, key) : null;
  // Suggested's threads active lately are offers, not asking: arriving passes them by.
  outline.selectedKey = near ?? landing(rows);
}

/** Where arriving lands: a log's newest row (a day is a log too), the pins view's first. */
const landing = (rows: Line[]): string | null =>
  outline.logged || !view.over ? (rows.at(-1)?.key ?? null) : arrivalKey(rows);

/** Whether the filter hides an entry that's in the thread on screen (or at Today, in no thread). */
export function hiddenByFilter(entry: Id): boolean {
  const is = (r: Line): boolean => isRow(r) && r.entry.id === entry;
  return !outline.rows.some(is) && outline.allRows.some(is);
}

/** Before the selected row goes away: select its neighbor instead. */
export function selectNeighbor(): void {
  const { rows, selIndex } = outline;
  outline.selectedKey = (nearRow(rows, selIndex + 1, 1) ?? nearRow(rows, selIndex - 1, -1))?.key ?? null;
}

/** From i on (or back), the first line that isn't a section's heading: after a row goes, the
 *  selection lands on another row, not on a heading. */
function nearRow(rows: readonly Line[], i: number, dir: 1 | -1): Line | undefined {
  for (let j = i; j >= 0 && j < rows.length; j += dir) {
    const r = rows[j];
    if (r && !("heading" in r)) return r;
  }
  return undefined;
}

/** The row to land on if row i goes: the next one that isn't inside it (nor a heading), else
 *  the one above. */
function besideOf(rows: Line[], i: number): string | null {
  const depth = rows[i]?.depth ?? 0;
  const next = rows.slice(i + 1).find((r) => r.depth <= depth && !("heading" in r));
  return (next ?? nearRow(rows, i - 1, -1))?.key ?? null;
}

/** Make a change to the selected row's entry, then keep it selected wherever its row is now (at
 *  Today it can move to another section, and from under a thread in Recent to the top); if it has
 *  no row any more, select its neighbor. */
export async function keepSelected<T>(change: () => Promise<T>): Promise<T> {
  const { rows, selIndex } = outline;
  const row = rows[selIndex];
  const beside = besideOf(rows, selIndex);
  const out = await change();
  const now = outline.rows.filter(isRow);
  const id = isRow(row) ? row.entry.id : null;
  const same = now.find((r) => r.key === row?.key) ?? now.find((r) => r.depth === 0 && r.entry.id === id);
  outline.selectedKey = same?.key ?? beside;
  return out;
}

/** From the entry box to the outline: land on the newest row, which then follows the tail. */
export function toOutline(): void {
  outline.selectedKey = outline.rows.at(-1)?.key ?? null;
  focusRoot();
}

// ---- folds ---------------------------------------------------------------------------------
export function setOpen(key: string, open: boolean): void {
  const { expanded } = outline;
  outline.expanded = open ? withKeys(expanded, [key]) : expanded.filter((k) => k !== key && !k.startsWith(`${key}/`));
}

/** l: open the selected thread's fold (or a long entry, in full, or the quiet line); if it's
 *  already open, step into it. */
export function openFold(): void {
  const r = outline.selLine;
  if (!r) return;
  if (notAFold(r)) return moreOn(r);
  if (!r.expanded) setOpen(r.key, true);
  else if (isRow(r) && !r.thread) return;
  else if (outline.rows[outline.selIndex + 1]?.depth === r.depth + 1) move(1);
  else if (r.section === "areas") flash("No threads in it, [[↵]] to go in");
  else flash("Empty thread, [[↵]] to go in and write there");
}

/** A line that isn't an entry's fold: a task line, a "more" line, a section's heading. */
const notAFold = (r: Line): boolean => "task" in r || "more" in r || "heading" in r;

/** l on a line that's no thread's fold: a folded section's heading opens (an open one steps in),
 *  a "more" line shows more (a task's line, nothing). */
function moreOn(r: Line): void {
  if ("heading" in r) {
    if (r.folded) folds.set(r.heading, false);
    else move(1);
  } else if ("more" in r && r.more) showMore(r.section);
}

/** h: fold an open thread (or a section, on its heading); otherwise go to what this row sits
 *  under: its thread, or at Today, its section's heading. */
export function closeFold(): void {
  const r = outline.selLine;
  if (!r) return;
  if ("more" in r) showFewer(r.section);
  else if ("heading" in r) folds.set(r.heading, true);
  else if (r.expanded) setOpen(r.key, false);
  else if (r.depth > 0) outline.selectedKey = r.key.slice(0, r.key.lastIndexOf("/"));
  else if (!outline.logged && r.section) outline.selectedKey = `section:${r.section}`;
}

export function toggleFold(): void {
  const r = outline.selLine;
  if (!r) return;
  if ("heading" in r) folds.set(r.heading, !r.folded);
  else if (!("more" in r)) setOpen(r.key, !r.expanded);
  else if (r.more) showMore(r.section);
  else showFewer(r.section);
}

/** A list's "more" line: five more of it (lately.ts). */
export function showMore(list: MoreSection): void {
  view.setShown(list, view.shown(list) + MORE_STEP);
}

/** A list back to five. */
export function showFewer(list: MoreSection): void {
  view.setShown(list, MORE_STEP);
}

/** zR opens every visible fold (repeat to go deeper); zM closes them all. */
export function openAllVisible(): void {
  const { expanded, rows } = outline;
  for (const s of folds.folded) folds.set(s, false); // folded sections too
  outline.expanded = withKeys(
    expanded,
    rows.filter((r) => (isRow(r) ? r.thread : !("task" in r) && !("more" in r) && !("heading" in r))).map((r) => r.key),
  );
}

export function closeAll(): void {
  const { found, allRows, rows } = outline;
  outline.expanded = closedUnder(found ? [...allRows, ...rows] : allRows, outline.expanded);
  showFewer("suggested");
  showFewer("unsorted");
}
