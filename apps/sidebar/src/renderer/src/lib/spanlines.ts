// A new line among This month's, This week's or the Plan's rows (NewLine.svelte), and dd on a month's or week's
// row (spans.ts in shared). A line is free text (the user, 2026-11-08: "basically free text. I
// don't want to impose any constraint on these"): the words as written, a new entry on the span
// (filed in its buffer, or on the day's plan); nothing read out of them, no thread looked up by
// name. One undo each. They're for the
// day on screen, and its week and month.
import { newId } from "$shared/ids";
import type { Draft, Id } from "$shared/model";
import { bufferOf, queueOf } from "$shared/buffers";
import { dayName } from "$shared/when";
import { dayStart, planFor } from "$shared/plan";
import { monthOf, weekOf } from "$shared/weeks";
import { offDrafts, onDrafts, type Span } from "$shared/spans";
import { perform } from "./history";
import { selectEntry } from "./selection.svelte";
import { store } from "./store.svelte";
import { dayInTime, inTime } from "./dayplan";
import { placedIn } from "./newline";
import { flash, type Adding } from "./ui.svelte";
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

/** Where it goes among the span's rows: the day's order, or the buffer's (none: at the end). */
function placeDrafts(entry: Id, span: Span, day: string, place: Omit<Adding, "span">): Draft[] {
  const m = store.model;
  if (span === "day") {
    const order = placedIn(
      inTime(planFor(m, day), dayInTime(m, day, Date.now())).map((i) => i.entry),
      entry,
      place,
    );
    return order ? [{ type: "arrange", data: { day, order } }] : [];
  }
  const buffer = bufferOf(m, span, day);
  const order =
    buffer &&
    placedIn(
      queueOf(m, span, day).map((e) => e.id),
      entry,
      place,
    );
  return buffer && order ? [{ type: "order", data: { thread: buffer.id, order } }] : [];
}

/** A new line's words, on the span, where the line was. The new entry's id. */
export async function addLine(words: string, { span, ...place }: Adding): Promise<Id | undefined> {
  const day = keyDay();
  if (day < view.today) {
    flash("That day's over: [[x]] logs what you did", "warn");
    return undefined;
  }
  const entry = newId();
  await perform(`on the ${span}`, [
    { type: "create", data: { entry, text: words } },
    ...onDrafts(store.model, entry, span, { day }),
    ...placeDrafts(entry, span, day, place),
  ]);
  selectEntry(entry);
  flash(`On ${spanWords(span, day)}, u to undo`);
  return entry;
}

/** dd on a week's or month's row: off it. */
export async function offSpan(entry: Id, span: "week" | "month"): Promise<void> {
  const day = keyDay();
  await perform(`off the ${span}`, offDrafts(store.model, entry, span, day));
  flash(`Off ${spanWords(span, day)}, u to undo`);
}
