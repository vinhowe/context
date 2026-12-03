// Subtree-aware Visual selection (V): computes minimal root rows and highlighted span keys
// at any nesting depth so subtrees travel cleanly with their parent and never double-apply.
import { isRow, type Line, type Row } from "./outline";

export interface VisualRange {
  /** Minimal root rows in outline order (descendants of another selected root are omitted). */
  roots: readonly Row[];
  /** Keys visually highlighted in the outline (selected roots plus their visible descendants). */
  keys: ReadonlySet<string>;
}

const EMPTY_KEYS: ReadonlySet<string> = new Set();
const EMPTY: VisualRange = { roots: [], keys: EMPTY_KEYS };

const isDescendant = (row: Row, roots: readonly Row[]): boolean => roots.some((p) => row.key.startsWith(`${p.key}/`));

const isCovered = (row: Row, roots: readonly Row[], rootKeys: ReadonlySet<string>): boolean =>
  rootKeys.has(row.key) || isDescendant(row, roots);

function highlightedKeys(rows: readonly Line[], roots: readonly Row[]): ReadonlySet<string> {
  const rootKeys = new Set(roots.map((r) => r.key));
  const keys = new Set<string>();
  for (const l of rows) {
    if (isRow(l) && isCovered(l, roots, rootKeys)) keys.add(l.key);
  }
  return keys;
}

/** Compute minimal root rows and full highlighted key set for a visual range between `anchor`
 *  and `selIndex` in `rows`. Works at depth 0 and nested depths (`depth > 0`). */
export function computeVisualRange(rows: readonly Line[], anchor: string | null, selIndex: number): VisualRange {
  if (anchor === null || selIndex < 0) return EMPTY;
  const a = rows.findIndex((r) => r.key === anchor);
  if (a < 0) return EMPTY;
  const from = Math.min(a, selIndex);
  const to = Math.max(a, selIndex);
  const roots: Row[] = [];
  for (let i = from; i <= to; i++) {
    const l = rows[i];
    if (isRow(l) && !isDescendant(l, roots)) roots.push(l);
  }
  return roots.length ? { roots, keys: highlightedKeys(rows, roots) } : EMPTY;
}
