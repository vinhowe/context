// Domain-agnostic, subtree-aware tree selection kernel shared by the Outliner,
// TaskTimelineSidebar, and AllWorkspaceSidebar.
//
// Supports:
// - Subtree-aware Visual range (`V` anchor, `j`/`k` stepping that skips already-covered
//   descendants and non-selectable headers, `o` anchor/cursor swap)
// - Arbitrary multi-select (`Shift+Click` range extend, `Cmd/Ctrl+Click` toggle) with the
//   exact same subtree deduplication so parent + child never double-apply
// - Connected capsule corner radius calculation matching `Entry.svelte` / `SidebarTreeRow.svelte`

export interface TreeNodeAdapter<N> {
  /** Stable unique key for this row in the flattened visible list. */
  keyOf(node: N): string;
  /** Whether this row can be selected as a root (false for section headings, toggle rows, etc.). */
  isSelectable(node: N): boolean;
  /** Whether `candidate` is a strict descendant of `ancestor` in the tree. */
  isDescendant(candidate: N, ancestor: N): boolean;
}

export interface TreeSelectionState {
  /** Visual / Shift+Click range anchor key (`null` when not in range selection). */
  readonly anchor: string | null;
  /** Explicit multi-select keys added/removed via Cmd/Ctrl+Click. */
  readonly toggledKeys: readonly string[];
}

export interface TreeSelection<N> {
  /** Minimal selected root nodes in list order (descendants of another selected root are omitted). */
  readonly roots: readonly N[];
  /** All highlighted keys in the list (selected roots plus their visible descendants). */
  readonly keys: ReadonlySet<string>;
}

export interface TreePointerResult {
  readonly selectedKey: string;
  readonly anchor: string | null;
  readonly toggledKeys: readonly string[];
}

export interface TreePointerModifiers {
  readonly shiftKey: boolean;
  readonly toggleKey: boolean;
}

const EMPTY_KEYS: ReadonlySet<string> = new Set();
const EMPTY: TreeSelection<never> = { roots: [], keys: EMPTY_KEYS };

function isDescendantOfAny<N>(node: N, roots: readonly N[], adapter: TreeNodeAdapter<N>): boolean {
  return roots.some((root) => adapter.isDescendant(node, root));
}

function collectHighlightedKeys<N>(
  rows: readonly N[],
  roots: readonly N[],
  adapter: TreeNodeAdapter<N>,
): ReadonlySet<string> {
  const rootKeys = new Set(roots.map((r) => adapter.keyOf(r)));
  const keys = new Set<string>();
  for (const node of rows) {
    if (!adapter.isSelectable(node)) continue;
    const key = adapter.keyOf(node);
    if (rootKeys.has(key) || isDescendantOfAny(node, roots, adapter)) {
      keys.add(key);
    }
  }
  return keys;
}

/** Build a `TreeNodeAdapter` for any flat list of rows linked by `parentKeyOf` (e.g. `parentId`). */
export function createParentIdAdapter<N>(
  rows: readonly N[],
  opts: {
    readonly keyOf: (node: N) => string;
    readonly parentKeyOf: (node: N) => string | null;
    readonly isSelectable: (node: N) => boolean;
  },
): TreeNodeAdapter<N> {
  const parentByKey = new Map<string, string | null>();
  for (const row of rows) {
    parentByKey.set(opts.keyOf(row), opts.parentKeyOf(row));
  }
  return {
    keyOf: opts.keyOf,
    isSelectable: opts.isSelectable,
    isDescendant(candidate: N, ancestor: N): boolean {
      const ancestorKey = opts.keyOf(ancestor);
      let cursor = parentByKey.get(opts.keyOf(candidate)) ?? opts.parentKeyOf(candidate);
      let hops = 0;
      const maxHops = parentByKey.size + 1;
      while (cursor !== null && hops < maxHops) {
        if (cursor === ancestorKey) return true;
        cursor = parentByKey.get(cursor) ?? null;
        hops += 1;
      }
      return false;
    },
  };
}

/** Compute minimal root nodes and full highlighted key set for a contiguous range between
 *  `anchor` and `selIndex` in `rows`. Works at any nesting depth. */
export function computeTreeRange<N>(
  rows: readonly N[],
  anchor: string | null,
  selIndex: number,
  adapter: TreeNodeAdapter<N>,
): TreeSelection<N> {
  if (anchor === null || selIndex < 0 || selIndex >= rows.length) return EMPTY;
  const anchorIndex = rows.findIndex((row) => adapter.keyOf(row) === anchor);
  if (anchorIndex < 0) return EMPTY;
  const from = Math.min(anchorIndex, selIndex);
  const to = Math.max(anchorIndex, selIndex);
  const roots: N[] = [];
  for (let i = from; i <= to; i += 1) {
    const node = rows[i];
    if (node !== undefined && adapter.isSelectable(node) && !isDescendantOfAny(node, roots, adapter)) {
      roots.push(node);
    }
  }
  return roots.length > 0 ? { roots, keys: collectHighlightedKeys(rows, roots, adapter) } : EMPTY;
}

/** Compute minimal root nodes and highlighted keys for combined Visual range + toggled multi-select. */
export function computeTreeSelection<N>(
  rows: readonly N[],
  selIndex: number,
  state: TreeSelectionState,
  adapter: TreeNodeAdapter<N>,
): TreeSelection<N> {
  if (state.toggledKeys.length === 0) {
    return computeTreeRange(rows, state.anchor, selIndex, adapter);
  }
  const candidateKeys = new Set<string>(state.toggledKeys);
  if (state.anchor !== null) {
    const range = computeTreeRange(rows, state.anchor, selIndex, adapter);
    for (const key of range.keys) candidateKeys.add(key);
  }
  const roots: N[] = [];
  for (const node of rows) {
    if (!adapter.isSelectable(node)) continue;
    if (!candidateKeys.has(adapter.keyOf(node))) continue;
    if (!isDescendantOfAny(node, roots, adapter)) {
      roots.push(node);
    }
  }
  return roots.length > 0 ? { roots, keys: collectHighlightedKeys(rows, roots, adapter) } : EMPTY;
}

function sameKeys(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const key of a) {
    if (!b.has(key)) return false;
  }
  return true;
}

function landIndex<N>(
  rows: readonly N[],
  range: TreeSelection<N>,
  at: { readonly i: number; readonly min: number; readonly dir: 1 | -1 },
  adapter: TreeNodeAdapter<N>,
): number {
  if (at.dir !== -1 || at.i < at.min) return at.i;
  const node = rows[at.i];
  const owner =
    node !== undefined && adapter.isSelectable(node)
      ? range.roots.find((root) => adapter.isDescendant(node, root))
      : undefined;
  const idx = owner !== undefined ? rows.findIndex((row) => adapter.keyOf(row) === adapter.keyOf(owner)) : -1;
  return idx >= at.min ? idx : at.i;
}

/** Next index for `j` (+1) or `k` (-1) in Visual mode so every step visibly changes the
 *  selection instead of stepping through already-highlighted descendants or non-selectable headers. */
export function stepTreeVisual<N>(
  rows: readonly N[],
  anchor: string | null,
  selIndex: number,
  dir: 1 | -1,
  adapter: TreeNodeAdapter<N>,
): number {
  const n = rows.length;
  if (n === 0 || selIndex < 0) return selIndex;
  const anchorIndex = anchor === null ? -1 : rows.findIndex((row) => adapter.keyOf(row) === anchor);
  if (anchorIndex < 0) return Math.max(0, Math.min(n - 1, selIndex + dir));
  const before = computeTreeRange(rows, anchor, selIndex, adapter).keys;
  for (let i = selIndex + dir; i >= 0 && i < n; i += dir) {
    const node = rows[i];
    if (node === undefined || !adapter.isSelectable(node)) continue;
    const next = computeTreeRange(rows, anchor, i, adapter);
    if (!sameKeys(before, next.keys)) {
      return landIndex(rows, next, { i, min: anchorIndex, dir }, adapter);
    }
  }
  return selIndex;
}

/** Vim `o` in Visual mode: swap cursor and anchor so either end of the range can be extended. */
export function swapTreeAnchor(
  anchor: string | null,
  selectedKey: string | null,
): { readonly anchor: string; readonly selectedKey: string } | null {
  if (anchor === null || selectedKey === null) return null;
  return { anchor: selectedKey, selectedKey: anchor };
}

/** Apply a pointer click (plain, Shift+Click range, or Cmd/Ctrl+Click toggle) to tree selection state. */
export function applyTreePointerClick<N>(
  rows: readonly N[],
  currentKey: string | null,
  state: TreeSelectionState,
  clickedKey: string,
  modifiers: TreePointerModifiers,
  adapter: TreeNodeAdapter<N>,
): TreePointerResult {
  const clickedNode = rows.find((row) => adapter.keyOf(row) === clickedKey);
  const clickedSelectable = clickedNode !== undefined && adapter.isSelectable(clickedNode);

  if (!modifiers.shiftKey && !modifiers.toggleKey) {
    return { selectedKey: clickedKey, anchor: null, toggledKeys: [] };
  }

  if (modifiers.shiftKey) {
    if (!clickedSelectable) {
      return { selectedKey: clickedKey, anchor: null, toggledKeys: [] };
    }
    const currentNode = currentKey !== null ? rows.find((row) => adapter.keyOf(row) === currentKey) : undefined;
    const currentSelectable = currentNode !== undefined && adapter.isSelectable(currentNode);
    const anchor = state.anchor ?? (currentSelectable && currentKey !== null ? currentKey : clickedKey);
    return { selectedKey: clickedKey, anchor, toggledKeys: [] };
  }

  // Cmd/Ctrl+Click toggle: materialize active range/cursor into a toggled set, then toggle clickedKey.
  if (!clickedSelectable) {
    return { selectedKey: clickedKey, anchor: null, toggledKeys: [] };
  }
  const currentIndex = currentKey !== null ? rows.findIndex((row) => adapter.keyOf(row) === currentKey) : -1;
  const seed = new Set<string>();
  if (state.toggledKeys.length > 0 || state.anchor !== null) {
    const active = computeTreeSelection(rows, currentIndex, state, adapter);
    for (const root of active.roots) seed.add(adapter.keyOf(root));
  } else if (currentKey !== null) {
    const currentNode = currentIndex >= 0 ? rows[currentIndex] : undefined;
    if (currentNode !== undefined && adapter.isSelectable(currentNode)) {
      seed.add(currentKey);
    }
  }

  if (seed.has(clickedKey)) {
    seed.delete(clickedKey);
  } else {
    seed.add(clickedKey);
  }

  const nextKeys = [...seed];
  if (nextKeys.length === 0) {
    return { selectedKey: clickedKey, anchor: null, toggledKeys: [] };
  }
  if (nextKeys.length === 1) {
    const only = nextKeys[0] ?? clickedKey;
    return { selectedKey: only, anchor: null, toggledKeys: [] };
  }
  const nextSelected = seed.has(clickedKey) ? clickedKey : (nextKeys.at(-1) ?? clickedKey);
  return { selectedKey: nextSelected, anchor: null, toggledKeys: nextKeys };
}

const CONNECTED_RADIUS = [
  "rounded-control",
  "rounded-t-control rounded-b-none",
  "rounded-t-none rounded-b-control",
  "rounded-none",
] as const;

/** Squircle corner classes for a row: Tier 0 `rounded-control` (6px), fused across contiguous highlighted rows. */
export function connectedSelectionRadius<N>(
  rows: readonly N[],
  index: number,
  selectedKeys: ReadonlySet<string> | undefined,
  keyOf: (node: N) => string,
): string {
  if (!selectedKeys || selectedKeys.size === 0) return "rounded-control";
  const inRange = (i: number): boolean => {
    const row = rows[i];
    return row !== undefined && selectedKeys.has(keyOf(row));
  };
  if (!inRange(index)) return "rounded-control";
  const mask = (inRange(index - 1) ? 2 : 0) + (inRange(index + 1) ? 1 : 0);
  return CONNECTED_RADIUS[mask] ?? "rounded-control";
}
