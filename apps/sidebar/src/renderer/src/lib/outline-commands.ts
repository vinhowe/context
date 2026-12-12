// Outline structure, section folding, glance navigation, and manual thread ordering (}, {, zf,
// glance headings, J/K, :bytime).
import { tick } from "svelte";
import { bufferOf, type Span } from "$shared/buffers";
import type { Id } from "$shared/model";
import { spotOf } from "./glance";
import { perform } from "./history";
import { outdent } from "./nesting";
import { isDaySection, isRow, SECTIONS, type DaySection, type Line, type Row, type Section } from "./outline";
import { movedBlockIn, reorderThreadOf, shownSiblings } from "./reorder";
import { folds } from "./sections.svelte";
import { keepSelected, moveTo, outline } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash } from "./ui.svelte";
import { switchTo, view } from "./view.svelte";

function sectionStarts(rows: readonly Line[]): { section: Section; at: number }[] {
  const out: { section: Section; at: number }[] = [];
  rows.forEach((r, at) => {
    if (r.depth === 0 && r.section && out.at(-1)?.section !== r.section) out.push({ section: r.section, at });
  });
  return out;
}

/** }: next section heading; {: current section heading, or previous if already on it. */
export function jumpSection(dir: 1 | -1): void {
  const all = sectionStarts(outline.rows);
  const sel = outline.selIndex;
  const target = dir > 0 ? all.find((s) => s.at > sel) : all.findLast((s) => s.at < sel);
  if (target) moveTo(target.at);
  else flash(dir > 0 ? "The last section" : "The first section");
}

/** zf: fold the section the selection is in, leaving selection on its heading. */
export function foldSection(): void {
  const s = outline.selLine?.section;
  if (!s) return;
  outline.selectedKey = `section:${s}`;
  folds.set(s, true);
}

/** Toggle a section's fold (opening moves selection to its heading). */
export function toggleSection(s: Section): void {
  if (folds.has(s)) void openSection(s);
  else folds.set(s, true);
}

/** Open a section (if folded) and move selection to its heading. */
export async function openSection(s: Section): Promise<void> {
  folds.set(s, false);
  await tick();
  const at = sectionStarts(outline.rows).find((x) => x.section === s)?.at;
  if (at !== undefined) moveTo(at);
}

/** Each non-empty section on screen with its top-level item count, in Today's order. */
export function sectionCounts(
  rows: readonly Line[],
  folded: Partial<Record<Section, number>>,
): { s: Section; n: number }[] {
  const counts = new Map<Section, number>();
  for (const r of rows) {
    if (isRow(r) && r.depth === 0 && r.section) counts.set(r.section, (counts.get(r.section) ?? 0) + 1);
  }
  return SECTIONS.map((s) => ({ s, n: counts.get(s) ?? folded[s] ?? 0 })).filter((c) => c.n > 0);
}

/** The glance day-section the selection is in (defaulting to today). */
export function sectionHere(): DaySection {
  const s = outline.selLine?.section ?? null;
  return isDaySection(s) ? s : "today";
}

/** At glance, the span and day of the section you're in (undefined elsewhere). */
export const glanceSpot = (): { span: Span; day: string } | undefined =>
  view.atGlance ? spotOf(sectionHere(), view.date) : undefined;

/** The thread on screen, or at glance the thread of the current section if already created. */
function threadHere(): Id | undefined {
  const spot = glanceSpot();
  return spot ? bufferOf(store.model, spot.span, spot.day)?.id : view.current?.id;
}

/** ↵ on a glance heading: open that day/week/month thread on its own. */
export function enterSection(s: DaySection): void {
  const { span, day } = spotOf(s, view.date);
  const made = bufferOf(store.model, span, day);
  if (made) {
    switchTo(made.id);
    return;
  }
  view.glance = false;
  view.span = span;
  view.looking = day === view.today ? null : day;
}

/** The thread's entries, in its current order. */
export const orderOf = (thread: Id): Id[] => view.seen.inOrder(thread, view.seen.members(thread)).map((e) => e.id);

const pathOf = (key: string): string => key.slice(0, key.lastIndexOf("/"));

/** J / K: move the selected row (or VISUAL sibling block) down or up among its siblings. */
export async function moveInThread(by: 1 | -1, target?: readonly Row[]): Promise<void> {
  const rows = target ?? outline.selectedRoots;
  const first = rows[0];
  if (!first) return;
  const root = threadHere();
  const thread = reorderThreadOf(first, root);
  if (!thread && !root) return;
  if (outline.found) {
    flash("A filter shows things as written: clear it to move them", "warn");
    return;
  }
  if (!thread) {
    flash("[[J]] and [[K]] move a thread's rows", "warn");
    return;
  }
  const parentPath = pathOf(first.key);
  if (!rows.every((r) => reorderThreadOf(r, root) === thread && pathOf(r.key) === parentPath)) {
    flash("Select sibling rows in the same thread to move together", "warn");
    return;
  }
  const next = movedBlockIn(
    orderOf(thread),
    shownSiblings(outline.rows, first),
    rows.map((r) => r.entry.id),
    by,
  );
  if (next) await keepSelected(() => perform("move", [{ type: "order", data: { thread, order: next } }]));
  else if (first.depth > 0) await outdent(rows, by < 0 ? "before" : "after");
}

/** :bytime: restore the thread to chronological (as-written) order. */
export async function byTimeCommand(): Promise<void> {
  const root = threadHere();
  const here = reorderThreadOf(outline.selRow, root);
  const thread = here && store.model.orders.of(here) ? here : root;
  if (!thread || !store.model.orders.of(thread)) {
    flash("It's in the order things were written already");
    return;
  }
  await perform("by time", [{ type: "order", data: { thread, order: [] } }]);
  flash("In the order things were written, u to undo");
}
