// The outline's state: its rows (outline.ts), which folds are open, and the selection. j/k and
// the fold keys move through it; the selection follows the tail as entries arrive. (Named apart
// from Outline.svelte: macOS file names ignore case, so ./outline.svelte would find the component.)
import { store } from "./store.svelte";
import { buildLayout, buildRootLayout, buildRows, rootDayBreak, rootTimeBreak, withKeys, type Row } from "./outline";
import { track } from "./track";
import { flash, focusRoot } from "./ui.svelte";
import { view } from "./view.svelte";
import type { Id } from "$shared/model";

class Outline {
  /** Open folds (and long entries shown in full), by row key. */
  expanded = $state<string[]>([]);
  selectedKey = $state<string | null>(null);
  /** The log's scroll box (half-page moves are measured against it). */
  log = $state<HTMLElement>();
  rows = $derived.by(() => {
    track(store.rev);
    return buildRows(store.model, view.current, view.current ? [] : view.top.sections, this.expanded);
  });
  topCount = $derived(this.rows.filter((r) => r.depth === 0).length);
  layout = $derived.by(() => {
    track(store.rev);
    const c = view.current;
    return c ? buildLayout(store.model.spansIn(c.id), this.rows) : buildLayout([], []);
  });
  /** At Today: section headings, and what's waiting for later days. */
  rootLayout = $derived(buildRootLayout(view.current ? [] : this.rows, view.current ? {} : view.top.waiting));
  selIndex = $derived.by(() => {
    if (!this.rows.length) return -1;
    const i = this.selectedKey ? this.rows.findIndex((r) => r.key === this.selectedKey) : -1;
    return i >= 0 ? i : this.rows.length - 1;
  });
  selRow = $derived(this.rows[this.selIndex]);
  selected = $derived(this.selRow?.entry);

  /** A day heading before row i: top-level entries only, when the day changes. */
  dayBreak(i: number): boolean {
    return view.current ? this.layout.rowDay.has(i) : rootDayBreak(this.rows, i);
  }

  /** A time before row i: top-level entries only, where a sitting starts. */
  timeBreak(i: number): boolean {
    return view.current ? this.layout.rowTime.has(i) : rootTimeBreak(this.rows, i);
  }
}

export const outline = new Outline();

export function moveTo(i: number): void {
  const { rows } = outline;
  const r = rows[Math.max(0, Math.min(rows.length - 1, i))];
  if (r) outline.selectedKey = r.key;
}

export function move(delta: number): void {
  moveTo(outline.selIndex + delta);
}

export function halfPage(): number {
  return Math.max(1, Math.floor((outline.log?.clientHeight ?? 400) / 2 / 44));
}

export function selectEntry(id: Id): void {
  const { rows } = outline;
  const r = rows.find((x) => x.entry.id === id && x.depth === 0) ?? rows.find((x) => x.entry.id === id);
  if (r) outline.selectedKey = r.key;
}

/** Before the selected row goes away: select its neighbor instead. */
export function selectNeighbor(): void {
  const { rows, selIndex } = outline;
  outline.selectedKey = (rows[selIndex + 1] ?? rows[selIndex - 1])?.key ?? null;
}

/** The row to land on if row i goes: the next one that isn't inside it, else the one above. */
function besideOf(rows: Row[], i: number): string | null {
  const depth = rows[i]?.depth ?? 0;
  return (rows.slice(i + 1).find((r) => r.depth <= depth) ?? rows[i - 1])?.key ?? null;
}

/** Make a change to the selected row's entry, then keep it selected wherever its row is now (at
 *  Today it can move to another section); if it has no row any more, select its neighbor. */
export async function keepSelected<T>(change: () => Promise<T>): Promise<T> {
  const { rows, selIndex } = outline;
  const key = rows[selIndex]?.key;
  const beside = besideOf(rows, selIndex);
  const out = await change();
  outline.selectedKey = outline.rows.some((r) => r.key === key) ? (key ?? null) : beside;
  return out;
}

/** From the entry box to the outline: land on the newest row, which then follows the tail. */
export function toOutline(): void {
  outline.selectedKey = outline.rows.at(-1)?.key ?? null;
  focusRoot();
}

// ---- folds ---------------------------------------------------------------------------------
export function setOpen(key: string, open: boolean): void {
  const { expanded } = outline;
  outline.expanded = open ? withKeys(expanded, [key]) : expanded.filter((k) => k !== key && !k.startsWith(`${key}/`));
}

/** l: open the selected thread's fold (or a long entry, in full); if it's already open, step
 *  into it. */
export function openFold(): void {
  const r = outline.selRow;
  if (!r) return;
  if (!r.expanded) setOpen(r.key, true);
  else if (!r.thread) return;
  else if (outline.rows[outline.selIndex + 1]?.depth === r.depth + 1) move(1);
  else flash("Empty thread, [[↵]] to go in and write there");
}

/** h: fold an open thread; otherwise go to the thread this row sits under. */
export function closeFold(): void {
  const r = outline.selRow;
  if (!r) return;
  if (r.expanded) setOpen(r.key, false);
  else if (r.depth > 0) outline.selectedKey = r.key.slice(0, r.key.lastIndexOf("/"));
}

export function toggleFold(): void {
  const r = outline.selRow;
  if (r) setOpen(r.key, !r.expanded);
}

/** zR opens every visible fold (repeat to go deeper); zM closes them all. */
export function openAllVisible(): void {
  const { expanded, rows } = outline;
  outline.expanded = withKeys(
    expanded,
    rows.filter((r) => r.thread).map((r) => r.key),
  );
}

export function closeAll(): void {
  const prefix = view.current?.id ?? "";
  outline.expanded = outline.expanded.filter((k) => !k.startsWith(`${prefix}/`));
}
