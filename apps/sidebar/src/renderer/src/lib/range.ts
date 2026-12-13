// Subtree-aware Visual & multi-select adapter for the Outliner (`Line` / `Row`).
// Delegates all range math, subtree deduplication, visual stepping, and pointer selection
// to the shared `tree-selection.ts` kernel.
import { isRow, type Line, type Row } from "./outline";
import {
  applyTreePointerClick,
  computeTreeRange,
  computeTreeSelection,
  stepTreeVisual,
  type TreeNodeAdapter,
  type TreePointerModifiers,
  type TreePointerResult,
  type TreeSelectionState,
} from "./tree-selection";

export interface VisualRange {
  /** Minimal root rows in outline order (descendants of another selected root are omitted). */
  roots: readonly Row[];
  /** Keys visually highlighted in the outline (selected roots plus their visible descendants). */
  keys: ReadonlySet<string>;
}

const OUTLINE_TREE_ADAPTER: TreeNodeAdapter<Line> = {
  keyOf: (line) => line.key,
  isSelectable: isRow,
  isDescendant: (candidate, ancestor) =>
    isRow(candidate) && isRow(ancestor) && candidate.key.startsWith(`${ancestor.key}/`),
};

const toVisualRange = (sel: { readonly roots: readonly Line[]; readonly keys: ReadonlySet<string> }): VisualRange => ({
  roots: sel.roots.filter(isRow),
  keys: sel.keys,
});

/** Compute minimal root rows and full highlighted key set for a visual range between `anchor`
 *  and `selIndex` in `rows`. Works at depth 0 and nested depths (`depth > 0`). */
export function computeVisualRange(rows: readonly Line[], anchor: string | null, selIndex: number): VisualRange {
  return toVisualRange(computeTreeRange(rows, anchor, selIndex, OUTLINE_TREE_ADAPTER));
}

/** Compute minimal root rows and highlighted keys for Visual range + Cmd/Ctrl+Click multi-select. */
export function computeOutlineSelection(
  rows: readonly Line[],
  selIndex: number,
  state: TreeSelectionState,
): VisualRange {
  return toVisualRange(computeTreeSelection(rows, selIndex, state, OUTLINE_TREE_ADAPTER));
}

/** Apply a pointer click (plain, Shift+Click range, Cmd/Ctrl+Click toggle) to Outliner selection. */
export function applyOutlinePointerClick(
  rows: readonly Line[],
  currentKey: string | null,
  state: TreeSelectionState,
  clickedKey: string,
  modifiers: TreePointerModifiers,
): TreePointerResult {
  return applyTreePointerClick(rows, currentKey, state, clickedKey, modifiers, OUTLINE_TREE_ADAPTER);
}

/** Next index for `j` (+1) or `k` (-1) in Visual mode so every step changes the actual visual
 *  selection instead of stepping through already-highlighted descendants (or non-row headers). */
export function visualStep(rows: readonly Line[], anchor: string | null, selIndex: number, dir: 1 | -1): number {
  return stepTreeVisual(rows, anchor, selIndex, dir, OUTLINE_TREE_ADAPTER);
}
