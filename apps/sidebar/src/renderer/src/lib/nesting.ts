// Tab / ⇧Tab, >> / << (docs/outliner.md step 4): one row or a VISUAL block of sibling rows a
// level in or out, as an outliner's. In, they join the preceding sibling's cross-post group (if
// plain) or nest under that sibling (if in the same group), preserving relative order. Out, they
// step out of their cross-post group or out of their parent row (adopting that parent's cross-post
// group). One atomic undo; VISUAL selection stays active on the moved rows.
import { type Draft, type Id } from "$shared/model";
import { crossPostsOf, precedingSiblingAt, sameParents } from "./crossposts";
import { openAsThread } from "./folding";
import { perform } from "./history";
import { orderOf } from "./outline-commands";
import { isGroup, isRow, type Row } from "./outline";
import { outline } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash, ui } from "./ui.svelte";
import { saveEdit } from "./edit";

/** `all` with `entries` placed consecutively right before/after `anchor` (none: end), preserving order. */
function placedBlockRelative(
  all: readonly Id[],
  entries: readonly Id[],
  anchor: Id | null,
  place: "before" | "after" = "after",
): Id[] {
  const moving = new Set(entries);
  const rest = all.filter((id) => !moving.has(id));
  if (anchor === null) return [...rest, ...entries];
  const idx = rest.indexOf(anchor);
  const i = idx < 0 ? rest.length : place === "before" ? idx : idx + 1;
  return [...rest.slice(0, i), ...entries, ...rest.slice(i)];
}

/** The row above line `i` at its level, under the same parent (none: it's the first there, or
 *  blocked by a folded cross-post group so Tab never tucks into hidden rows). */
function siblingAbove(i: number): Row | undefined {
  const r = outline.rows[i];
  if (!isRow(r)) return undefined;
  const above = precedingSiblingAt(outline.rows, i - 1, r.depth);
  return above?.context === r.context ? above : undefined;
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

/** The key of the line a row's key is under (its path less its last step). */
const pathOf = (key: string): string => key.slice(0, key.lastIndexOf("/"));

/** True when all selected rows are siblings under the exact same parent fold & context. */
function sameSiblings(rows: readonly Row[]): boolean {
  const first = rows[0];
  if (!first?.context) return false;
  const parent = pathOf(first.key);
  return rows.every((r) => r.context === first.context && r.depth === first.depth && pathOf(r.key) === parent);
}

/** Out of `from` and into `to`, placed consecutively before/after `anchor` (none: last). */
function movedBlock(
  entries: readonly Id[],
  from: Id,
  to: Id,
  anchor: Id | null,
  place: "before" | "after" = "after",
): Draft[] {
  const drafts: Draft[] = [];
  for (const entry of entries) {
    if (store.model.get(entry)?.filings.has(to) !== true) drafts.push({ type: "file", data: { entry, thread: to } });
    drafts.push({ type: "unfile", data: { entry, thread: from } });
  }
  drafts.push({ type: "order", data: { thread: to, order: placedBlockRelative(orderOf(to), entries, anchor, place) } });
  return drafts;
}

/** Remap selectedKey and (if active) VISUAL anchor to the rows' new keys under `under`, keeping
 *  selection and VISUAL mode locked onto the moved rows. */
async function moveRowsTo(
  where: { rows: readonly Row[]; under: string; near: string },
  drafts: Draft[],
  label: string,
): Promise<void> {
  const { rows, under, near } = where;
  const keyMap = new Map(rows.map((r) => [r.key, `${under}/${r.entry.id}`]));
  const curSel = outline.selectedKey ?? "";
  const nextSel = keyMap.get(curSel) ?? `${under}/${rows[0]?.entry.id ?? ""}`;
  outline.moving = { from: curSel, to: nextSel, near };
  outline.selectedKey = nextSel;
  if (outline.anchor) outline.anchor = keyMap.get(outline.anchor) ?? outline.anchor;
  if (outline.toggledKeys.length > 0) {
    outline.toggledKeys = outline.toggledKeys.map((k) => keyMap.get(k) ?? k);
  }
  await perform(label, drafts);
}

async function adoptCrossPosts(rows: readonly Row[], aboveCross: readonly { id: Id; title: string }[]): Promise<void> {
  const drafts: Draft[] = rows.flatMap((r) =>
    aboveCross
      .filter((t) => !r.entry.filings.has(t.id))
      .map((t) => ({ type: "file" as const, data: { entry: r.entry.id, thread: t.id } })),
  );
  if (drafts.length) await perform("into cross-post", drafts);
  flash(`Also in ${aboveCross.map((t) => t.title).join(", ")}, u to undo`);
}

/** Tab / >>: the selected row (or VISUAL sibling block) a level in — first into the preceding
 *  sibling's cross-post group if all are plain, otherwise nested under that sibling (only when in
 *  the same cross-post group, unfiling shared cross-post parents so children aren't double-filed). */
export async function indent(target?: readonly Row[]): Promise<void> {
  const rows = target ?? outline.selectedRoots;
  const first = rows[0];
  if (!first || !sameSiblings(rows) || !first.context) {
    flash(
      rows.length > 1 ? "Select sibling rows at the same level" : "Nothing above it at its level to go under",
      "warn",
    );
    return;
  }
  const above = siblingAbove(outline.rows.findIndex((l) => l.key === first.key));
  if (!above) {
    flash("Nothing above it at its level to go under", "warn");
    return;
  }
  const aboveCross = crossPostsOf(store.model, above);
  const rowCrosses = rows.map((r) => crossPostsOf(store.model, r));
  if (aboveCross.length > 0 && rowCrosses.every((c) => c.length === 0)) {
    return adoptCrossPosts(rows, aboveCross);
  }
  if (!rowCrosses.every((c) => sameParents(c, aboveCross))) {
    flash("Nothing above it at its level to go under", "warn");
    return;
  }
  openAsThread(above.key);
  const aboveSet = new Set(aboveCross.map((t) => t.id));
  const dropCross: Draft[] = rows.flatMap((r, idx) =>
    (rowCrosses[idx] ?? [])
      .filter((t) => aboveSet.has(t.id))
      .map((t) => ({ type: "unfile" as const, data: { entry: r.entry.id, thread: t.id } })),
  );
  const drafts = [
    ...movedBlock(
      rows.map((r) => r.entry.id),
      first.context,
      above.entry.id,
      null,
    ),
    ...dropCross,
  ];
  await moveRowsTo({ rows, under: above.key, near: above.key }, drafts, "in a level");
}

/** ⇧Tab / <<: the selected row (or VISUAL sibling block) a level out — first out of their
 *  cross-post parents, otherwise out of their parent row (adopting that parent's cross-post group
 *  so each ⇧Tab steps left exactly one visual column). `place` controls whether the popped block
 *  lands immediately before (`K` past top) or after (`⇧Tab` / `J` past bottom) its parent. */
export async function outdent(target?: readonly Row[], place: "before" | "after" = "after"): Promise<void> {
  const rows = target ?? outline.selectedRoots;
  const first = rows[0];
  if (!first || !sameSiblings(rows) || !first.context) {
    flash(rows.length > 1 ? "Select sibling rows at the same level" : "It's at the top level here already", "warn");
    return;
  }
  const rowCrosses = rows.map((r) => crossPostsOf(store.model, r));
  if (rowCrosses.some((c) => c.length > 0)) {
    if (!rowCrosses.every((c) => c.length > 0)) {
      flash("Select rows at the same indent level", "warn");
      return;
    }
    const drafts: Draft[] = rows.flatMap((r, idx) =>
      (rowCrosses[idx] ?? []).map((t) => ({ type: "unfile" as const, data: { entry: r.entry.id, thread: t.id } })),
    );
    await perform("out of cross-post", drafts);
    const names = [...new Set(rowCrosses.flat().map((t) => t.title))].join(", ");
    flash(`No longer in ${names}, u to undo`);
    return;
  }
  const firstIndex = outline.rows.findIndex((l) => l.key === first.key);
  const parent = parentRow(firstIndex);
  if (!parent?.context) {
    flash("It's at the top level here already", "warn");
    return;
  }
  const parentCross = crossPostsOf(store.model, parent);
  const adoptCross: Draft[] = rows.flatMap((r) =>
    parentCross
      .filter((t) => !r.entry.filings.has(t.id))
      .map((t) => ({ type: "file" as const, data: { entry: r.entry.id, thread: t.id } })),
  );
  const ids = rows.map((r) => r.entry.id);
  const drafts = [...movedBlock(ids, first.context, parent.context, parent.entry.id, place), ...adoptCross];
  return moveRowsTo({ rows, under: pathOf(parent.key), near: parent.key }, drafts, "out a level");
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
