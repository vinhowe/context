// Today's marks between its lines (rootlayout.ts): the Plan's (dayplan.ts), and the new line where
// o, O or p opened it, or the week asking (newline.ts).
import { weekAsks } from "$shared/weeks";
import { withPlanMarks, type DayInTime } from "./dayplan";
import type { Line } from "./lines";
import { withNewLine } from "./newline";
import type { RootLayout } from "./rootlayout";
import { store } from "./store.svelte";
import { track } from "./track";
import { ui } from "./ui.svelte";

export function todayMarks(layout: RootLayout, rows: Line[], t: DayInTime | undefined): RootLayout {
  track(store.rev);
  const marks = withPlanMarks(layout, rows, t);
  if (!t) return marks;
  return withNewLine(marks, rows, { adding: ui.adding, asks: weekAsks(store.model, new Date(ui.now)) });
}
