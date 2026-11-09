// o, O and p at Today: a new line among the month's, the week's or the Plan's rows (NewLine.svelte),
// as vim opens one: o after the selected row, O before it, on a heading first in its list; p at the
// end of the list you're on (else the Plan's). Elsewhere o and O are the entry box, and p in a
// thread is the entry box saying on today (#today), so what's written is filed there and on the day.
import type { Id } from "$shared/model";
import type { Span } from "$shared/spans";
import { compose } from "./compose.svelte";
import { isRow, type Line } from "./lines";
import type { Section } from "./outline";
import { SPAN_OF } from "./rootlayout";
import { moveTo, outline } from "./selection.svelte";
import { flash, focusComposer, ui } from "./ui.svelte";
import { view } from "./view.svelte";

const SECTION: Record<Span, Section> = { day: "plan", week: "week", month: "month" };

/** The span's top row at line `i` or above it (what's open under a row is its), if any. */
function topRowAt(rows: readonly Line[], i: number, span: Span): Id | undefined {
  for (let k = i; k >= 0; k--) {
    const r = rows[k];
    if (r?.section !== SECTION[span] || "heading" in r) return undefined;
    if (isRow(r) && r.depth === 0) return r.entry.id;
  }
  return undefined;
}

/** The list the selected line is in, if it's one a line can be written in. */
function spanHere(): Span | undefined {
  const l = outline.rows[outline.selIndex];
  if (!l || view.current || outline.found) return undefined;
  return "heading" in l ? SPAN_OF[l.heading] : l.section ? SPAN_OF[l.section] : undefined;
}

/** Can one be written on the day on screen? */
function writable(): boolean {
  if (view.date >= view.today) return true;
  flash("That day's over: [[x]] logs what you did", "warn");
  return false;
}

/** o (after) and O (before). */
export function openLine(before: boolean): void {
  const span = spanHere();
  if (!span) return focusComposer();
  if (!writable()) return;
  const at = topRowAt(outline.rows, outline.selIndex, span);
  ui.adding = { span, at, before: before && !!at };
}

/** p. */
export function startAdd(): void {
  if (view.current) {
    compose.today = true;
    focusComposer();
    return;
  }
  if (!writable()) return;
  const here = spanHere();
  const span = here === "week" || here === "month" ? here : "day";
  // (Today's rows are drawn as they come into view: the list's end is selected first, so the line
  // is drawn there to take the keyboard.)
  const end = outline.rows.findLastIndex((x) => x.section === SECTION[span]);
  if (end >= 0) moveTo(end);
  ui.adding = { span, at: topRowAt(outline.rows, end, span) };
}
