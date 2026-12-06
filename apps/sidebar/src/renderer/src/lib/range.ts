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

const sameKeys = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => {
  if (a.size !== b.size) return false;
  for (const k of a) if (!b.has(k)) return false;
  return true;
};

function landIndex(rows: readonly Line[], range: VisualRange, at: { i: number; min: number; dir: 1 | -1 }): number {
  if (at.dir !== -1 || at.i < at.min) return at.i;
  const line = rows[at.i];
  const owner = isRow(line) ? range.roots.find((r) => line.key.startsWith(`${r.key}/`)) : undefined;
  const idx = owner ? rows.findIndex((r) => r.key === owner.key) : -1;
  return idx >= at.min ? idx : at.i;
}

/** Next index for `j` (+1) or `k` (-1) in Visual mode so every step changes the actual visual
 *  selection instead of stepping through already-highlighted descendants (or non-row headers). */
export function visualStep(rows: readonly Line[], anchor: string | null, selIndex: number, dir: 1 | -1): number {
  const n = rows.length;
  if (!n || selIndex < 0) return selIndex;
  const a = anchor === null ? -1 : rows.findIndex((r) => r.key === anchor);
  if (a < 0) return Math.max(0, Math.min(n - 1, selIndex + dir));
  const before = computeVisualRange(rows, anchor, selIndex).keys;
  for (let i = selIndex + dir; i >= 0 && i < n; i += dir) {
    if (!isRow(rows[i])) continue;
    const next = computeVisualRange(rows, anchor, i);
    if (!sameKeys(before, next.keys)) return landIndex(rows, next, { i, min: a, dir });
  }
  return selIndex;
}
