// Pure row-reordering helpers for J / K (orderkeys.ts): resolves which parent thread governs a
// row's sibling order and collects the visible siblings in that exact parent fold.
import type { Id } from "$shared/model";
import { isDirectorySection, isRow, type Line, type Row } from "./outline";

/** The key of the line a row's key is under (its path less its last step). */
const pathOf = (key: string): string => key.slice(0, key.lastIndexOf("/"));

/** The parent thread whose custom order governs `r`, or undefined when `r` is in a non-ordered
 *  view (e.g. By area, Recent, top-level Linked from / day log, or the collapsed closed drawer). */
export function reorderThreadOf(r: Row | undefined, rootThread: Id | undefined): Id | undefined {
  if (!r?.context) return undefined;
  if (r.depth === 0) return r.context === rootThread ? r.context : undefined;
  if (isDirectorySection(r.section)) return undefined;
  if (pathOf(r.key) === `${r.context}/closed`) return undefined;
  return r.context;
}

/** Visible sibling entry IDs sharing `r`'s exact parent fold in `rows`. */
export function shownSiblings(rows: readonly Line[], r: Row): Id[] {
  const parentPath = pathOf(r.key);
  return rows.flatMap((x) =>
    isRow(x) && x.depth === r.depth && x.context === r.context && pathOf(x.key) === parentPath ? [x.entry.id] : [],
  );
}

/** Move a contiguous block of `entries` one visible sibling step down (`1`) or up (`-1`),
 *  preserving relative order and returning `undefined` at an end. */
export function movedBlockIn(
  all: readonly Id[],
  shown: readonly Id[],
  entries: readonly Id[],
  by: 1 | -1,
): Id[] | undefined {
  if (!entries.length) return undefined;
  const indices = entries.map((id) => shown.indexOf(id));
  if (indices.some((i) => i < 0)) return undefined;
  const first = Math.min(...indices);
  const last = Math.max(...indices);
  const neighbor = shown[by > 0 ? last + 1 : first - 1];
  if (!neighbor) return undefined;
  const moving = new Set(entries);
  const ordered = shown.filter((id) => moving.has(id));
  const rest = all.filter((id) => !moving.has(id));
  const at = rest.indexOf(neighbor);
  if (at < 0) return undefined;
  const insertAt = by > 0 ? at + 1 : at;
  return [...rest.slice(0, insertAt), ...ordered, ...rest.slice(insertAt)];
}
