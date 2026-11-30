// Pure row-reordering helpers for J / K (orderkeys.ts): resolves which parent thread governs a
// row's sibling order and collects the visible siblings in that exact parent fold.
import type { Id } from "$shared/model";
import { isRow, type Line, type Row } from "./outline";

/** The key of the line a row's key is under (its path less its last step). */
const pathOf = (key: string): string => key.slice(0, key.lastIndexOf("/"));

/** The parent thread whose custom order governs `r`, or undefined when `r` is in a non-ordered
 *  view (e.g. By area, Recent, top-level Linked from / day log, or the collapsed closed drawer). */
export function reorderThreadOf(r: Row | undefined, rootThread: Id | undefined): Id | undefined {
  if (!r?.context) return undefined;
  if (r.depth === 0) return r.context === rootThread ? r.context : undefined;
  if (r.section === "areas" || r.section === "recent") return undefined;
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
