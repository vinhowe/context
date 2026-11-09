// The add lines at the end of This month, This week and the Plan, and dd on a month's or week's
// row (spans.ts in shared). A line is free text (the user, 2026-11-08: "basically free text. I
// don't want to impose any constraint on these"): the words as written, a new entry on the span
// (filed in its buffer, or on the day's plan); nothing read out of them, no thread looked up by
// name. One undo each. They're for the
// day on screen, and its week and month.
import { newId } from "$shared/ids";
import type { Id } from "$shared/model";
import { dayName } from "$shared/when";
import { dayStart } from "$shared/plan";
import { monthOf, weekOf } from "$shared/weeks";
import { offDrafts, onDrafts, type Span } from "$shared/spans";
import { perform } from "./history";
import { selectEntry } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash } from "./ui.svelte";
import { view } from "./view.svelte";

/** The day on screen (in a thread: today), whose week and month these are. */
const keyDay = (): string => (view.current ? view.today : view.date);

/** Which day, week or month, in words: this one, or which. */
function spanWords(span: Span, day: string): string {
  if (span === "day") return day === view.today ? "the day" : dayName(day, view.today);
  if (span === "week") {
    const week = weekOf(day);
    return week === weekOf(view.today) ? "this week" : `the week of ${dayName(week, view.today)}`;
  }
  if (monthOf(day) === monthOf(view.today)) return "this month";
  return dayStart(day).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

/** An add line's line: the words, on the span. */
export async function addLine(words: string, span: Span): Promise<void> {
  const day = keyDay();
  if (day < view.today) {
    flash("That day's over: [[x]] logs what you did", "warn");
    return;
  }
  const entry = newId();
  await perform(`on the ${span}`, [
    { type: "create", data: { entry, text: words } },
    ...onDrafts(store.model, entry, span, { day }),
  ]);
  selectEntry(entry);
  flash(`On ${spanWords(span, day)}, u to undo`);
}

/** dd on a week's or month's row: off it. */
export async function offSpan(entry: Id, span: "week" | "month"): Promise<void> {
  const day = keyDay();
  await perform(`off the ${span}`, offDrafts(store.model, entry, span, day));
  flash(`Off ${spanWords(span, day)}, u to undo`);
}
