// The outline's state: its rows (outline.ts), or with a filter on, the rows it finds where it
// looks (scope.ts), which folds are open, and the selection. j/k and the fold keys move through
// it; the selection follows the tail as entries arrive. (Named apart from Outline.svelte: macOS
// file names ignore case, so ./outline.svelte would find the component.)
import { withHeadings } from "./headings";
import { GLANCE } from "./glance";
import { folds, foldedTop } from "./sections.svelte";
import type { Id } from "$shared/model";
import { appliedAt, type Applied } from "./filters.svelte";
import { store } from "./store.svelte";
import { groupOutline } from "./crossposts";
import {
  arrivalKey,
  buildLayout,
  buildRows,
  filingRows,
  isGroup,
  isRow,
  nearestShown,
  rootDayBreak,
  rootTimeBreak,
  type Line,
} from "./outline";
import { buildRootLayout } from "./rootlayout";
import { computeOutlineSelection } from "./range";
import { filingsAt, matching, uniqueEntryCount } from "./scope";
import { track } from "./track";
import { focusRoot } from "./ui.svelte";
import { focusedView, type View } from "./view.svelte";
import { forwarding } from "./forward";
import { childrenFirst, linksOf } from "./backlinks";

const EXPANDED_KEY = "sidebar.expandedFolds";
const SHUT_KEY = "sidebar.shutFolds";
const MAX_SAVED_FOLDS = 500;

function loadFolds(key: string): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(v) ? v.filter((s): s is string => typeof s === "string").slice(-MAX_SAVED_FOLDS) : [];
  } catch {
    return [];
  }
}

function saveFolds(key: string, list: readonly string[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(list.slice(-MAX_SAVED_FOLDS)));
  } catch {
    /* kept for this session only */
  }
}

class Outline {
  constructor(readonly view: View) {}

  private _expanded = $state<string[]>(loadFolds(EXPANDED_KEY));
  private _shut = $state<string[]>(loadFolds(SHUT_KEY));

  /** Open folds (and long entries shown in full), by row key; persisted on this device. */
  get expanded(): string[] {
    return this._expanded;
  }
  set expanded(next: string[]) {
    this._expanded = next;
    saveFolds(EXPANDED_KEY, next);
  }

  /** Folds you closed in default-open outlines (threads and Glance); persisted on this device. */
  get shut(): string[] {
    return this._shut;
  }
  set shut(next: string[]) {
    this._shut = next;
    saveFolds(SHUT_KEY, next);
  }
  /** Ephemeral inline peeks of private groups/rows, scoped to the current view (auto-clears on navigation). */
  private peekedScope = $state<{ readonly scopeKey: string; readonly keys: readonly string[] }>({
    scopeKey: "",
    keys: [],
  });
  private currentPeekScope(): string {
    return `${this.view.current?.id ?? ""}|${this.view.date}|${this.view.over ?? ""}`;
  }
  activePeeked: ReadonlySet<string> = $derived.by(() =>
    this.peekedScope.scopeKey === this.currentPeekScope()
      ? // eslint-disable-next-line svelte/prefer-svelte-reactivity -- ephemeral computed ReadonlySet
        new Set(this.peekedScope.keys)
      : // eslint-disable-next-line svelte/prefer-svelte-reactivity -- ephemeral computed ReadonlySet
        new Set<string>(),
  );
  hasActivePeek = $derived(this.activePeeked.size > 0);

  setPeek(key: string, open: boolean): void {
    const scopeKey = this.currentPeekScope();
    const prev = this.peekedScope.scopeKey === scopeKey ? this.peekedScope.keys : [];
    const next = open ? (prev.includes(key) ? prev : [...prev, key]) : prev.filter((k) => k !== key);
    this.peekedScope = { scopeKey, keys: next };
  }

  clearPeeks(): void {
    this.peekedScope = { scopeKey: this.currentPeekScope(), keys: [] };
  }
  selectedKey = $state<string | null>(null);
  /** A row being moved (a key is a path, so its key changes): selected where it's going, and
   *  until it's there, shown selected where it was. */
  moving: { from: string; to: string; near: string } | null = null;
  /** The log's scroll box (half-page moves are measured against it). */
  log = $state<HTMLElement>();
  /** The sections on screen, the folded ones' entries left out (sections.svelte.ts). */
  folding = $derived.by(() => {
    track(store.rev);
    const { current, hidden } = this.view;
    const top = current
      ? linksOf(store.model, current, hidden)
      : this.view.pins
        ? this.view.pinGroups
        : this.view.top.sections;
    return foldedTop(top, folds.folded);
  });
  /** Every row, filter or not, with cross-post GroupLines and authoritative visualDepth. */
  allRows = $derived.by(() => {
    track(store.rev);
    const open = { expanded: this.expanded, shut: this.shut, peeked: this.activePeeked };
    const built = buildRows(this.view.seen, this.view.current, this.folding.sections, open);
    const headed = (rows: Line[]): Line[] =>
      withHeadings(rows, {
        folded: this.folding.counts,
        kept: this.view.atGlance ? GLANCE : [],
        waiting: this.view.pins || this.view.current ? {} : this.view.top.waiting,
        said: this.view.said,
      });
    // In a thread, its children, then Linked from (backlinks.ts).
    const raw = this.view.current
      ? childrenFirst(built, headed)
      : !this.view.over && !this.view.atGlance
        ? built
        : headed(built);
    return groupOutline(raw, {
      model: store.model,
      shut: this.shut,
      atGlance: this.view.atGlance,
      today: this.view.today,
      hidden: this.view.hidden,
      peeked: this.activePeeked,
    });
  });
  /** The filter on screen: the thread's, or Today's, over everything (none in the pins view,
   *  which is every pin). */
  applied = $derived.by(() => (this.view.over ? undefined : appliedAt(this.view.inThread?.id ?? null)));
  /** Every filing it looks through, oldest first (scope.ts). */
  scope = $derived.by(() => {
    track(store.rev);
    const a = this.applied;
    return a ? filingsAt(store.model, store.rev, a) : undefined;
  });
  /** The filings it shows. */
  found = $derived.by(() => {
    track(store.rev);
    const { applied: a, scope } = this;
    return a && scope
      ? matching(store.model, a.filter, scope).filter((f) => !this.view.hidden.has(f.entry.id))
      : undefined;
  });
  /** The rows shown: with a filter, one per filing it shows, as one log (each row in its filing's
   *  thread), with what's open beneath them and cross-post groups respecting day/time breaks. */
  rows = $derived.by(() => {
    if (!this.found) return this.allRows;
    const raw = filingRows(this.view.seen, this.found, {
      expanded: this.expanded,
      shut: this.shut,
      peeked: this.activePeeked,
    });
    const breaks = buildLayout(raw);
    return groupOutline(raw, {
      model: store.model,
      shut: [],
      hasBreak: (i) => breaks.rowDay.has(i) || breaks.rowTime.has(i),
    });
  });
  topCount = $derived(this.allRows.filter((r) => isRow(r) && r.depth === 0).length);
  scopeCount = $derived.by(() => (this.scope ? uniqueEntryCount(this.scope, this.view.hidden) : this.topCount));
  shownCount = $derived(this.found?.length ?? this.topCount);
  /** A filter's rows show the days and sittings they're from. A thread is an outline
   *  (docs/outliner.md): no days, sittings or time spent among its rows; the day's log says when. */
  layout = $derived(buildLayout(this.found ? this.rows : []));
  /** A log of its own (a thread's, or a filter's), not a view's sections. */
  logged = $derived.by(() => !!this.view.current || !!this.found);
  /** Over a thread (the threads view, the log): what's waiting for later days at the end of each
   *  section (the pins view: its groups' headings). */
  rootLayout = $derived.by(() =>
    buildRootLayout(this.logged ? [] : this.rows, this.logged || this.view.pins ? {} : this.view.top.waiting),
  );
  /** V / Shift+Click: where a visual selection started (the selected row is its other end); null: not in VISUAL. */
  anchor = $state<string | null>(null);
  /** Cmd/Ctrl+Click: explicit multi-selected row keys outside a contiguous Visual anchor range. */
  toggledKeys = $state<readonly string[]>([]);
  /** Subtree-aware multi-selection: minimal root rows + all highlighted keys (any depth). */
  visual = $derived.by(() =>
    computeOutlineSelection(this.rows, this.selIndex, {
      anchor: this.anchor,
      toggledKeys: this.toggledKeys,
    }),
  );
  /** True while VISUAL range mode (`anchor !== null`) is active with at least one selected row. */
  inVisual = $derived(this.anchor !== null && this.visual.roots.length > 0);
  /** True while either VISUAL range mode or Cmd/Ctrl+Click multi-select is active. */
  hasMultiSelect = $derived(this.visual.roots.length > 0);
  /** Highlighted keys of the visual/multi selection (roots + their visible descendants). */
  range = $derived(this.visual.keys);
  /** Canonical batch targets: selected roots when in VISUAL or multi-select, else `[selRow]` (or `[]`). */
  selectedRoots = $derived.by(() => {
    if (this.visual.roots.length) return this.visual.roots;
    return this.selRow ? [this.selRow] : [];
  });
  selIndex = $derived.by(() => {
    if (!this.rows.length) return -1;
    const key = this.selectedKey;
    const i = key ? this.rows.findIndex((r) => r.key === key) : -1;
    if (i >= 0) return i;
    // A row moving (nesting.ts): where it was until it's where it's going, else the row it's
    // going under or out of.
    const m = this.moving?.to === key ? this.moving : null;
    for (const k of m ? [m.from, m.near] : []) {
      const was = this.rows.findIndex((r) => r.key === k);
      if (was >= 0) return was;
    }
    // None yet: the last line.
    return this.rows.length - 1;
  });
  /** The selected line: a row, or By area's quiet line. */
  selLine = $derived(this.rows[this.selIndex]);
  /** The selected row (none on the quiet line: it's no entry). */
  selRow = $derived(isRow(this.selLine) ? this.selLine : undefined);
  selected = $derived(this.selRow?.entry);

  /** A day heading before row i: top-level entries only, when the day changes. */
  dayBreak(i: number): boolean {
    return this.logged ? this.layout.rowDay.has(i) : rootDayBreak(this.rows, i);
  }

  /** A time before row i: top-level entries only, where a sitting starts. */
  timeBreak(i: number): boolean {
    return this.logged ? this.layout.rowTime.has(i) : rootTimeBreak(this.rows, i);
  }

  /** The filter the selection was last kept for (keepShown). */
  keptFor: Applied | undefined;
}

export type { Outline };
export const makeOutline = (v: View): Outline => new Outline(v);

const at = $state({ outline: new Outline(focusedView()) });
/** The outline of the pane with the keyboard (panes.svelte.ts): what the keys act on. */
export const outline: Outline = forwarding(() => at.outline);
export const focusedOutline = (): Outline => at.outline;
export function focusOutline(o: Outline): void {
  at.outline = o;
}

export function moveTo(i: number): void {
  const { rows } = outline;
  const r = rows[Math.max(0, Math.min(rows.length - 1, i))];
  if (r) {
    if (outline.toggledKeys.length > 0 && outline.anchor === null) outline.toggledKeys = [];
    outline.selectedKey = r.key;
  }
}

export function move(delta: number): void {
  moveTo(outline.selIndex + delta);
}

export function halfPage(): number {
  return Math.max(1, Math.floor((outline.log?.clientHeight ?? 400) / 2 / 44));
}

export function selectEntry(id: Id): void {
  const { rows } = outline;
  const is = (x: Line): boolean => isRow(x) && x.entry.id === id;
  const r = rows.find((x) => is(x) && x.depth === 0) ?? rows.find(is);
  if (r) outline.selectedKey = r.key;
}

/** The selected row hidden by the filter (or, as a filter comes, changes or goes, not among the
 *  rows at all): select the nearest one still shown in the thread's log, else where arriving
 *  lands (a log's newest row, a day's too; the pins view's first). In pane `o`. */
export function keepShown(o: Outline): void {
  const { selectedKey: key, rows, applied } = o;
  const changed = applied !== o.keptFor;
  o.keptFor = applied;
  if (key === null || (!o.found && !changed) || rows.some((r) => r.key === key)) return;
  const near = o.view.current ? nearestShown(o.allRows, rows, key) : null;
  o.selectedKey = near ?? landing(o, rows);
}

/** Where arriving lands: a log's newest row (a day is a log too), the pins view's first. */
const landing = (o: Outline, rows: Line[]): string | null =>
  o.logged || !o.view.over ? (rows.at(-1)?.key ?? null) : arrivalKey(rows);

/** Whether the filter hides an entry that's in the thread on screen (or at Today, in no thread). */
export function hiddenByFilter(entry: Id): boolean {
  const is = (r: Line): boolean => isRow(r) && r.entry.id === entry;
  return !outline.rows.some(is) && outline.allRows.some(is);
}

/** Before the selected row goes away: select its neighbor instead. */
export function selectNeighbor(): void {
  const { rows, selIndex } = outline;
  outline.selectedKey = (nearRow(rows, selIndex + 1, 1) ?? nearRow(rows, selIndex - 1, -1))?.key ?? null;
}

/** From i on (or back), the first line that isn't a heading or cross-post group header: after a
 *  row goes, the selection lands on another row, not on a heading or disappearing group. */
function nearRow(rows: readonly Line[], i: number, dir: 1 | -1): Line | undefined {
  for (let j = i; j >= 0 && j < rows.length; j += dir) {
    const r = rows[j];
    if (r && !("heading" in r) && !isGroup(r)) return r;
  }
  return undefined;
}

/** The row to land on if row i goes: the next one that isn't inside it (nor a heading/group), else
 *  the one above. */
function besideOf(rows: Line[], i: number): string | null {
  const depth = rows[i]?.depth ?? 0;
  const next = rows.slice(i + 1).find((r) => r.depth <= depth && !("heading" in r) && !isGroup(r));
  return (next ?? nearRow(rows, i - 1, -1))?.key ?? null;
}

/** Make a change to the selected row's entry, then keep it selected wherever its row is now (at
 *  Today it can move to another section, and from under a thread in Recent to the top); if it has
 *  no row any more, select its neighbor. */
export async function keepSelected<T>(change: () => Promise<T>): Promise<T> {
  const { rows, selIndex } = outline;
  const row = rows[selIndex];
  const beside = besideOf(rows, selIndex);
  const out = await change();
  const now = outline.rows.filter(isRow);
  const id = isRow(row) ? row.entry.id : null;
  const same = now.find((r) => r.key === row?.key) ?? now.find((r) => r.depth === 0 && r.entry.id === id);
  outline.selectedKey = same?.key ?? beside;
  return out;
}

/** From the entry box to the outline: back on the row you were on (the user, 2026-11-18: "it should
 *  put me back where I was"); if it's gone, the newest. */
export function toOutline(): void {
  const { rows, selectedKey: key } = outline;
  if (!rows.some((r) => r.key === key)) outline.selectedKey = rows.at(-1)?.key ?? null;
  focusRoot();
}
