// Reactive tree selection controller shared by TaskTimelineSidebar and AllWorkspaceSidebar.
// Wraps the pure `tree-selection.ts` kernel (same engine as the Outliner) in Svelte 5 runes:
// - Normal cursor + Visual anchor (`V`, `o`, subtree-aware `j`/`k`, `Esc`)
// - Pointer multi-select (`Shift+Click` range extend, `Cmd/Ctrl+Click` toggle)
// - Connected capsule radius calculation (`connectedSelectionRadius`)
import {
  applyTreePointerClick,
  computeTreeSelection,
  connectedSelectionRadius,
  createParentIdAdapter,
  stepTreeVisual,
  swapTreeAnchor,
  type TreeNodeAdapter,
  type TreeSelection,
} from "../tree-selection";

export interface SidebarTreeSelectionConfig<R> {
  readonly getRows: () => readonly R[];
  readonly keyOf: (row: R) => string;
  readonly parentKeyOf: (row: R) => string | null;
  readonly isSelectable: (row: R) => boolean;
  readonly getFallbackRowId: (rows: readonly R[]) => string | null;
  readonly onRevealRow?: (rowId: string | null) => void;
}

export class SidebarTreeSelection<R> {
  cursorRowId = $state<string | null>(null);
  anchor = $state<string | null>(null);
  toggledKeys = $state<readonly string[]>([]);

  private readonly cfg: SidebarTreeSelectionConfig<R>;

  constructor(cfg: SidebarTreeSelectionConfig<R>) {
    this.cfg = cfg;
  }

  readonly rows = $derived.by<readonly R[]>(() => this.cfg.getRows());

  readonly adapter = $derived.by<TreeNodeAdapter<R>>(() =>
    createParentIdAdapter(this.rows, {
      keyOf: this.cfg.keyOf,
      parentKeyOf: this.cfg.parentKeyOf,
      isSelectable: this.cfg.isSelectable,
    }),
  );

  readonly indexById = $derived.by<ReadonlyMap<string, number>>(() => {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- ephemeral computed lookup map
    const map = new Map<string, number>();
    const list = this.rows;
    for (let i = 0; i < list.length; i += 1) {
      const row = list[i];
      if (row !== undefined) map.set(this.cfg.keyOf(row), i);
    }
    return map;
  });

  readonly cursorIndex = $derived.by<number>(() => {
    if (this.rows.length === 0) return -1;
    if (this.cursorRowId !== null) {
      const idx = this.indexById.get(this.cursorRowId);
      if (idx !== undefined) return idx;
    }
    const fallback = this.cfg.getFallbackRowId(this.rows);
    if (fallback !== null) {
      const idx = this.indexById.get(fallback);
      if (idx !== undefined) return idx;
    }
    return 0;
  });

  readonly cursorRow = $derived<R | null>(this.cursorIndex >= 0 ? (this.rows[this.cursorIndex] ?? null) : null);

  readonly selection = $derived<TreeSelection<R>>(
    computeTreeSelection(
      this.rows,
      this.cursorIndex,
      { anchor: this.anchor, toggledKeys: this.toggledKeys },
      this.adapter,
    ),
  );

  /** True when Vim Visual range (`V` / `Shift+Click`) is active. */
  readonly inVisual = $derived(this.anchor !== null && this.selection.roots.length > 0);

  /** True when either Visual range or `Cmd/Ctrl+Click` multi-select is active. */
  readonly hasMultiSelect = $derived(this.selection.roots.length > 0);

  /** All highlighted keys in visual/multi-select (selected roots plus visible descendants). */
  readonly rangeKeys = $derived<ReadonlySet<string>>(this.selection.keys);

  /** Canonical batch targets: selected roots when in visual/multi-select, else `[cursorRow]` (or `[]`). */
  readonly selectedRoots = $derived.by<readonly R[]>(() => {
    if (this.selection.roots.length > 0) return this.selection.roots;
    return this.cursorRow !== null ? [this.cursorRow] : [];
  });

  /** Number of selected minimal roots when visual/multi-select is active (0 in normal single-cursor mode). */
  readonly multiCount = $derived(this.selection.roots.length);

  radiusFor(rowId: string): string {
    if (this.rangeKeys.size === 0) return "rounded-control";
    const idx = this.indexById.get(rowId);
    if (idx === undefined) return "rounded-control";
    return connectedSelectionRadius(this.rows, idx, this.rangeKeys, this.cfg.keyOf);
  }

  setCursor(rowId: string | null, opts?: { readonly keepMulti?: boolean }): void {
    if (!opts?.keepMulti && this.anchor === null && this.toggledKeys.length > 0) {
      this.toggledKeys = [];
    }
    this.cursorRowId = rowId;
    this.cfg.onRevealRow?.(rowId);
  }

  clearMulti(): void {
    this.anchor = null;
    this.toggledKeys = [];
  }

  toggleVisual(): void {
    if (this.anchor !== null || this.toggledKeys.length > 0) {
      this.clearMulti();
      return;
    }
    const row = this.cursorRow;
    if (row !== null && this.cfg.isSelectable(row)) {
      this.anchor = this.cfg.keyOf(row);
    }
  }

  swapVisualEnd(): void {
    const curKey = this.cursorRow !== null ? this.cfg.keyOf(this.cursorRow) : this.cursorRowId;
    const swapped = swapTreeAnchor(this.anchor, curKey);
    if (!swapped) return;
    this.anchor = swapped.anchor;
    this.setCursor(swapped.selectedKey, { keepMulti: true });
  }

  stepVisual(dir: -1 | 1): void {
    if (this.rows.length === 0) return;
    const base = this.cursorIndex >= 0 ? this.cursorIndex : 0;
    const nextIdx = stepTreeVisual(this.rows, this.anchor, base, dir, this.adapter);
    const nextRow = this.rows[nextIdx];
    if (nextRow !== undefined) {
      this.setCursor(this.cfg.keyOf(nextRow), { keepMulti: true });
    }
  }

  /**
   * Handle a pointer click on `rowId`:
   * - `Shift+Click` / `Cmd+Click` / `Ctrl+Click`: updates range/toggled selection and returns `true`
   *   so the caller suppresses default single-item open and keeps focus on the sidebar tree.
   * - Plain click (or `Option+Click` split): clears multi-select and returns `false` so open proceeds.
   */
  handlePointerClick(rowId: string, event: MouseEvent): boolean {
    const shiftKey = event.shiftKey;
    const toggleKey = event.metaKey || event.ctrlKey;
    if (!shiftKey && !toggleKey) {
      this.clearMulti();
      this.cursorRowId = rowId;
      return false;
    }
    const curKey = this.cursorRow !== null ? this.cfg.keyOf(this.cursorRow) : this.cursorRowId;
    const next = applyTreePointerClick(
      this.rows,
      curKey,
      { anchor: this.anchor, toggledKeys: this.toggledKeys },
      rowId,
      { shiftKey, toggleKey },
      this.adapter,
    );
    this.cursorRowId = next.selectedKey;
    this.anchor = next.anchor;
    this.toggledKeys = next.toggledKeys;
    return true;
  }
}
