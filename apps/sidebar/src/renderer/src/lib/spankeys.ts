// wd ww wm ("when"): the selected row (or a run chosen with V) moved to the day, the week or the
// month (spans.ts in shared): off the one it's shown in, if it's shown in one of their threads, and
// on where it goes, of the same day (in any other thread, today's, and it's only put on). One undo.
import type { Draft, Id } from "$shared/model";
import { moveDrafts, type Span } from "$shared/spans";
import { perform } from "./history";
import { isRow, type Row } from "./outline";
import { keepSelected, outline } from "./selection.svelte";
import { endRange } from "./threadof";
import { store } from "./store.svelte";
import { flash } from "./ui.svelte";
import { view } from "./view.svelte";

/** The span whose thread a row is shown in, if it's one. */
const fromOf = (r: Row): Span | undefined => (r.context ? store.model.buffers.keyOf(r.context)?.span : undefined);

/** The day a row's move is about: its day's, if it's in a day's thread; at Today, the day on screen;
 *  in a thread, today. */
const dayOfRow = (r: Row | undefined): string =>
  (r?.context ? store.model.buffers.dayOf(r.context) : undefined) ?? (view.inThread ? view.today : view.date);

/** The rows it acts on: the run, or the selected row. */
function chosen(): Row[] {
  const sel = outline.selRow;
  if (!outline.range.size) return sel ? [sel] : [];
  return outline.rows.filter((r): r is Row => isRow(r) && outline.range.has(r.key));
}

const WORDS: Record<Span, string> = { day: "the day", week: "the week", month: "the month" };

export async function moveToSpan(to: Span): Promise<void> {
  const day = dayOfRow(outline.selRow);
  if (day < view.today) {
    flash("That day's over", "warn");
    return;
  }
  const rows = chosen();
  endRange();
  const seen = new Set<Id>();
  const drafts: Draft[] = [];
  for (const r of rows) {
    if (seen.has(r.entry.id)) continue;
    seen.add(r.entry.id);
    drafts.push(...moveDrafts(store.model, { entry: r.entry.id, to, from: fromOf(r) }, { day }));
  }
  if (!drafts.length) {
    flash(rows.length ? `Already on ${WORDS[to]}` : "Nothing to move", "warn");
    return;
  }
  await keepSelected(() => perform(`to ${WORDS[to]}`, drafts));
  flash(`To ${WORDS[to]}, u to undo`);
}
