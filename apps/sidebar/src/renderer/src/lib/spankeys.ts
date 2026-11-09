// wd ww wm ("when"): the selected row (or a run chosen with V) moved to the day, the week or the month of
// the day on screen (in a thread: today's), off where it was at Today (spans.ts in shared): one
// undo. On a row from yesterday, moving it lets it go there; on any other row (a thread's entry,
// a suggestion, the log) it's only put on.
import type { Draft, Id } from "$shared/model";
import { moveDrafts, type From, type Span } from "$shared/spans";
import { perform } from "./history";
import { isRow, type Row } from "./outline";
import { keepSelected, outline } from "./selection.svelte";
import { endRange } from "./threadof";
import { store } from "./store.svelte";
import { flash } from "./ui.svelte";
import { view } from "./view.svelte";
import { keyDay } from "./withkeys";

/** Where a row at Today is, as a span (or from yesterday); elsewhere, nowhere. */
function fromOf(r: Row): From | undefined {
  if (view.current || r.depth !== 0) return undefined;
  if (r.section === "plan" || r.section === "done") return "day";
  if (r.section === "week" || r.section === "month" || r.section === "yesterday") return r.section;
  return undefined;
}

/** The rows it acts on: the run, or the selected row. */
function chosen(): Row[] {
  const sel = outline.selRow;
  if (!outline.range.size) return sel ? [sel] : [];
  return outline.rows.filter((r): r is Row => isRow(r) && outline.range.has(r.key));
}

const WORDS: Record<Span, string> = { day: "the day", week: "the week", month: "the month" };

export async function moveToSpan(to: Span): Promise<void> {
  const day = keyDay();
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
