// The fold keys (l h za zR zM, and a click on a fold's arrow): which folds are open. Most open
// when you open them (outline.expanded); in the thread on screen, its threads are open until you
// fold them (outline.shut), as an outliner's are (docs/outliner.md).
import { isDaySection, isGroup, isRow, type Line, type Section } from "./outline";
import { closedUnder, withKeys } from "./openfolds";
import { folds } from "./sections.svelte";
import { move, outline } from "./selection.svelte";
import { flash } from "./ui.svelte";

/** Opens by default: non-private cross-post GroupLines everywhere, and child threads in any outline (the
 *  thread on screen, or Glance's day/week/month sections); not under "N closed", private groups, or directory views. */
function byDefault(r: Line | undefined): boolean {
  if (isGroup(r)) return !r.private;
  if (!isRow(r) || !r.thread || r.private) return false;
  if (isDaySection(r.section)) return true;
  const c = outline.view.current;
  return !!c && r.key.startsWith(`${c.id}/`) && !r.key.startsWith(`${c.id}/closed`);
}

export function setOpen(key: string, open: boolean): void {
  const line = outline.rows.find((r) => r.key === key);
  if ((isGroup(line) || isRow(line)) && line.private) {
    outline.setPeek(key, open);
    return;
  }
  if (byDefault(line)) {
    outline.shut = open ? outline.shut.filter((k) => k !== key) : withKeys(outline.shut, [key]);
    return;
  }
  const { expanded } = outline;
  outline.expanded = open ? withKeys(expanded, [key]) : expanded.filter((k) => k !== key && !k.startsWith(`${key}/`));
}

const isDayKey = (key: string): boolean => isDaySection(key.split("/")[0] as Section);

/** The fold at `key` open as a thread's, though it may not be one yet (a row about to have one
 *  put under it: nesting.ts): in any outline (a thread or Glance), folds open by default, so only
 *  not shut; elsewhere, opened. */
export function openAsThread(key: string): void {
  const c = outline.view.current;
  const defaultOpen =
    !outline.found && (isDayKey(key) || (!!c && key.startsWith(`${c.id}/`) && !key.startsWith(`${c.id}/closed`)));
  if (defaultOpen) outline.shut = outline.shut.filter((k) => k !== key);
  else outline.expanded = withKeys(outline.expanded, [key]);
}

/** Open the container a row is written inside (a folded section's heading, a folded cross-post
 *  group, or a row's fold that may not be a thread yet: newrow.ts). */
export function openContainer(key: string): void {
  const line = outline.rows.find((r) => r.key === key);
  if (line && "heading" in line) folds.set(line.heading, false);
  else if ((isGroup(line) || isRow(line)) && line.private) outline.setPeek(key, true);
  else if (isGroup(line)) outline.shut = outline.shut.filter((k) => k !== key);
  else openAsThread(key);
}

function stepIntoOpen(r: Line): void {
  const next = outline.rows[outline.selIndex + 1];
  if (isGroup(r)) {
    if (next?.visualDepth === r.visualDepth + 1) move(1);
    return;
  }
  if (isRow(r) && !r.thread) return;
  if (next?.depth === r.depth + 1) move(1);
  else if (r.section === "areas") flash("No threads in it, [[↵]] to go in");
  else flash("Empty thread, [[↵]] to go in and write there");
}

/** l: open the selected fold (thread, cross-post group, long entry, or quiet line); if it's
 *  already open, step into it. */
export function openFold(): void {
  const r = outline.selLine;
  if (!r) return;
  if (notAFold(r)) return moreOn(r);
  if (!r.expanded) setOpen(r.key, true);
  else stepIntoOpen(r);
}

/** A line that isn't an entry's fold: a task line, a section's heading. */
const notAFold = (r: Line): boolean => "task" in r || "heading" in r;

/** l on a line that's no thread's fold: a folded section's heading opens (an open one steps in),
 *  (a task's line, nothing). */
function moreOn(r: Line): void {
  if ("heading" in r) {
    if (r.folded !== undefined) folds.set(r.heading, false);
    else move(1);
  }
}

function parentOfClosed(r: Line): string | undefined {
  if (isGroup(r)) return r.parentKey ?? (!outline.logged && r.section ? `section:${r.section}` : undefined);
  if (isRow(r) && r.groupKey) return r.groupKey;
  if (r.depth > 0) return r.key.slice(0, r.key.lastIndexOf("/"));
  return !outline.logged && r.section ? `section:${r.section}` : undefined;
}

/** h / zc: fold an open thread, cross-post group, or section; otherwise jump up to what this line
 *  sits under (its cross-post group, parent row, or section heading). */
export function closeFold(): void {
  const r = outline.selLine;
  if (!r) return;
  if ("heading" in r) folds.set(r.heading, true);
  else if (r.expanded) setOpen(r.key, false);
  else {
    const up = parentOfClosed(r);
    if (up) outline.selectedKey = up;
  }
}

export function toggleFold(): void {
  const r = outline.selLine;
  if (!r) return;
  if ("heading" in r) folds.set(r.heading, r.folded === undefined);
  else setOpen(r.key, !r.expanded);
}

/** zR opens every visible fold (repeat to go deeper); zM closes them all. */
export function openAllVisible(): void {
  const { expanded, rows } = outline;
  for (const s of folds.folded) folds.set(s, false); // folded sections too
  outline.shut = [];
  outline.expanded = withKeys(
    expanded,
    rows
      .filter((r) => (isRow(r) ? r.thread && !r.private : !("task" in r) && !("heading" in r) && !isGroup(r)))
      .map((r) => r.key),
  );
}

const isTopLevelLine = (l: Line): boolean =>
  "heading" in l || "quiet" in l || (isGroup(l) && !l.parentKey) || (isRow(l) && l.depth === 0 && !l.groupKey);

/** Enclosing top-level line at or above `selIndex` (strictly decreasing index scan: cannot loop). */
function topAncestorKey(rows: readonly Line[], selIndex: number): string | null {
  for (let i = Math.min(selIndex, rows.length - 1); i >= 0; i--) {
    const line = rows[i];
    if (line && isTopLevelLine(line)) return line.key;
  }
  return null;
}

export function closeAll(): void {
  const { found, allRows, rows, selIndex } = outline;
  const top = topAncestorKey(rows, selIndex);
  outline.clearPeeks();
  outline.expanded = closedUnder(found ? [...allRows, ...rows] : allRows, outline.expanded);
  outline.shut = withKeys(
    outline.shut,
    allRows.filter(byDefault).map((r) => r.key),
  );
  if (top && outline.rows.some((r) => r.key === top)) outline.selectedKey = top;
}
