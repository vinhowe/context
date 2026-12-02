// Tab / ⇧Tab, >> / << (docs/outliner.md step 4): a row in a level or out one, as an outliner's.
// In, it goes under the row above it at its level (a thread from then on, if it wasn't), as its
// last; out, it leaves the row it's under for that row's own thread, right after it. Only the
// parent it's shown under changes: its other threads keep it. One undo. Editing, the text is
// saved first and editing carries on; a row being written (newrow.ts) moves before it's kept.
import { type Draft, type Id } from "$shared/model";
import { crossPostsOf, precedingSiblingAt, sameParents } from "./crossposts";
import { openAsThread } from "./folding";
import { perform } from "./history";
import { orderOf } from "./orderkeys";
import { isGroup, isRow, type Row } from "./outline";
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

/** The row above line `i` at its level, under the same parent (none: it's the first there, or
 *  blocked by a folded cross-post group so Tab never tucks into hidden rows). */
function siblingAbove(i: number): Row | undefined {
  const r = outline.rows[i];
  if (!isRow(r)) return undefined;
  const above = precedingSiblingAt(outline.rows, i - 1, r.depth);
  return above && above.context === r.context ? above : undefined;
}

/** The row line `i` is shown under (none: it's at the top of what's on screen). */
function parentRow(i: number): Row | undefined {
  const r = outline.rows[i];
  for (let j = i - 1; isRow(r) && j >= 0; j--) {
    const l = outline.rows[j];
    if (!l) return undefined;
    if (isGroup(l)) continue;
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

/** Where a row will be once it's moved `under` the row with that key (a key is a path): selected
 *  as the move's made, so the selection never loses it (until it's there, it's where it was, or
 *  `near`: the row it goes under or comes out of). */
async function moveTo(
  where: { entry: Id; under: string; near: string },
  drafts: Draft[],
  label: string,
): Promise<void> {
  const { entry, under, near } = where;
  const to = `${under}/${entry}`;
  outline.moving = { from: outline.selectedKey ?? "", to, near };
  outline.selectedKey = to;
  await perform(label, drafts);
}

/** The key of the line a row's key is under (its path less its last step). */
const pathOf = (key: string): string => key.slice(0, key.lastIndexOf("/"));

/** Tab / >>: the selected row a level in — first into the preceding sibling's cross-post group
 *  if this row has none, otherwise nested under that sibling (unfiling shared cross-post parents
 *  so the child isn't double-filed). */
export async function indent(): Promise<void> {
  const i = outline.selIndex;
  const r = outline.rows[i];
  const above = siblingAbove(i);
  if (!isRow(r) || !r.context || !above) {
    flash("Nothing above it at its level to go under", "warn");
    return;
  }
  const rCross = crossPostsOf(store.model, r);
  const aboveCross = crossPostsOf(store.model, above);
  if (rCross.length === 0 && aboveCross.length > 0) {
    const drafts: Draft[] = aboveCross.map((t) => ({ type: "file", data: { entry: r.entry.id, thread: t.id } }));
    await perform("into cross-post", drafts);
    flash(`Also in ${aboveCross.map((t) => t.title).join(", ")}, u to undo`);
    return;
  }
  // A cross-posted row sits inside its GroupLine — Tab can only nest it under a preceding sibling
  // in that SAME GroupLine, never teleporting across a GroupLine header into a row outside it.
  if (rCross.length > 0 && !sameParents(rCross, aboveCross)) {
    flash("Nothing above it at its level to go under", "warn");
    return;
  }
  openAsThread(above.key);
  const aboveSet = new Set(aboveCross.map((t) => t.id));
  const dropCross: Draft[] = rCross
    .filter((t) => aboveSet.has(t.id))
    .map((t) => ({ type: "unfile", data: { entry: r.entry.id, thread: t.id } }));
  const drafts = [...moved(r.entry.id, r.context, above.entry.id, null), ...dropCross];
  await moveTo({ entry: r.entry.id, under: above.key, near: above.key }, drafts, "in a level");
}

/** ⇧Tab / <<: the selected row a level out — first out of its cross-post parents (staying in the
 *  current thread/day, undoable), otherwise out of the parent row it is nested under (adopting
 *  that parent's cross-post group so each ⇧Tab steps left exactly one visual column). */
export async function outdent(): Promise<void> {
  const i = outline.selIndex;
  const r = outline.rows[i];
  if (!isRow(r) || !r.context) {
    flash("It's at the top level here already", "warn");
    return;
  }
  const cross = crossPostsOf(store.model, r);
  if (cross.length > 0) {
    const drafts: Draft[] = cross.map((t) => ({ type: "unfile", data: { entry: r.entry.id, thread: t.id } }));
    await perform("out of cross-post", drafts);
    flash(`No longer in ${cross.map((t) => t.title).join(", ")}, u to undo`);
    return;
  }
  const parent = parentRow(i);
  if (!parent?.context) {
    flash("It's at the top level here already", "warn");
    return;
  }
  const parentCross = crossPostsOf(store.model, parent);
  const adoptCross: Draft[] = parentCross
    .filter((t) => !r.entry.filings.has(t.id))
    .map((t) => ({ type: "file", data: { entry: r.entry.id, thread: t.id } }));
  const drafts = [...moved(r.entry.id, r.context, parent.context, parent.entry.id), ...adoptCross];
  return moveTo({ entry: r.entry.id, under: pathOf(parent.key), near: parent.key }, drafts, "out a level");
}

/** Tab / ⇧Tab editing a row: saved, moved, and editing it again where it is now (it stays put,
 *  still open, if it can't go). */
export async function shiftEditing(text: string, dir: 1 | -1): Promise<void> {
  const insert = ui.vimMode === "insert" ? "end" : false;
  const id = outline.selRow?.entry.id;
  await saveEdit(text);
  await (dir > 0 ? indent() : outdent());
  const key = outline.selectedKey; // (where it is now, or will be in a moment)
  if (id && key) ui.editing = { kind: "entry", key, id, insert, cursor: "end" };
}
