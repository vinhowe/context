// Tab / ⇧Tab, >> / << (docs/outliner.md step 4): a row in a level or out one, as an outliner's.
// In, it goes under the row above it at its level (a thread from then on, if it wasn't), as its
// last; out, it leaves the row it's under for that row's own thread, right after it. Only the
// parent it's shown under changes: its other threads keep it. One undo. Editing, the text is
// saved first and editing carries on; a row being written (newrow.ts) moves before it's kept.
import { tick } from "svelte";
import type { Draft, Id } from "$shared/model";
import { setOpen } from "./folding";
import { perform } from "./history";
import { orderOf } from "./orderkeys";
import { isRow, type Row } from "./outline";
import { outline } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash, ui } from "./ui.svelte";
import { saveEdit } from "./edit";

/** `all` with `entry` right after `after` (none: last), every entry named. */
function placedAfter(all: readonly Id[], entry: Id, after: Id | null): Id[] {
  const rest = all.filter((id) => id !== entry);
  const i = after === null ? rest.length : rest.indexOf(after) + 1;
  return [...rest.slice(0, i), entry, ...rest.slice(i)];
}

/** The row above line `i` at its level, under the same parent (none: it's the first there). */
function siblingAbove(i: number): Row | undefined {
  const r = outline.rows[i];
  if (!isRow(r)) return undefined;
  for (let j = i - 1; j >= 0; j--) {
    const l = outline.rows[j];
    if (!isRow(l) || l.depth < r.depth) return undefined;
    if (l.depth === r.depth) return l.context === r.context ? l : undefined;
  }
  return undefined;
}

/** The row line `i` is shown under (none: it's at the top of what's on screen). */
function parentRow(i: number): Row | undefined {
  const r = outline.rows[i];
  for (let j = i - 1; isRow(r) && j >= 0; j--) {
    const l = outline.rows[j];
    if (!isRow(l)) return undefined;
    if (l.depth === r.depth - 1) return l;
  }
  return undefined;
}

/** Out of `from` and into `to`, right after `after` there (none: last). */
function moved(entry: Id, from: Id, to: Id, after: Id | null): Draft[] {
  const filed = store.model.get(entry)?.filings.has(to) === true;
  return [
    ...(filed ? [] : [{ type: "file" as const, data: { entry, thread: to } }]),
    { type: "unfile", data: { entry, thread: from } },
    { type: "order", data: { thread: to, order: placedAfter(orderOf(to), entry, after) } },
  ];
}

/** The row of `entry` under `parent` selected again, where it is now. */
async function reselect(entry: Id, parent: Id): Promise<Row | undefined> {
  await tick();
  const rows = outline.rows.filter(isRow);
  const row = rows.find((r) => r.entry.id === entry && r.context === parent) ?? rows.find((r) => r.entry.id === entry);
  if (row) outline.selectedKey = row.key;
  return row;
}

/** Tab / >>: the selected row a level in. Its row now, if it moved. */
export async function indent(): Promise<Row | undefined> {
  const i = outline.selIndex;
  const r = outline.rows[i];
  const above = siblingAbove(i);
  if (!isRow(r) || !r.context || !above) {
    flash("Nothing above it at its level to go under", "warn");
    return undefined;
  }
  await perform("in a level", moved(r.entry.id, r.context, above.entry.id, null));
  setOpen(above.key, true);
  return reselect(r.entry.id, above.entry.id);
}

/** ⇧Tab / <<: the selected row a level out. Its row now, if it moved. */
export async function outdent(): Promise<Row | undefined> {
  const i = outline.selIndex;
  const r = outline.rows[i];
  const parent = parentRow(i);
  if (!isRow(r) || !r.context || !parent?.context) {
    flash("It's at the top level here already", "warn");
    return undefined;
  }
  await perform("out a level", moved(r.entry.id, r.context, parent.context, parent.entry.id));
  return reselect(r.entry.id, parent.context);
}

/** Tab / ⇧Tab editing a row: saved, moved, and editing it again where it is now (it stays put,
 *  still open, if it can't go). */
export async function shiftEditing(text: string, dir: 1 | -1): Promise<void> {
  const insert = ui.vimMode === "insert" ? "end" : false;
  await saveEdit(text);
  const row = (await (dir > 0 ? indent() : outdent())) ?? outline.selRow;
  if (row) ui.editing = { kind: "entry", key: row.key, id: row.entry.id, insert, cursor: "end" };
}
