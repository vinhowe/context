// Today's marks between its lines (rootlayout.ts): the Plan's (dayplan.ts), the day's notes and how
// to fill an empty Plan at the top of the day (it has no heading), and the new line where o, O or p
// opened it, or the week asking (newline.ts).
import { weekAsks } from "$shared/weeks";
import { withPlanMarks, type DayInTime } from "./dayplan";
import type { Line } from "./lines";
import { withNewLine } from "./newline";
import type { RootLayout, RootMark } from "./rootlayout";
import { store } from "./store.svelte";
import { track } from "./track";
import { ui } from "./ui.svelte";
import { view } from "./view.svelte";

/** At the top of the day's own part: its notes, and on today or a later day with nothing on the
 *  Plan, how to fill it. */
function dayTop(layout: RootLayout, rows: Line[], t: DayInTime | undefined): RootLayout {
  if (view.current || view.over || view.part !== "day") return layout;
  const empty = !!t && !rows.some((r) => r.section === "plan");
  const top: RootMark[] = [
    { key: "notes:day", notes: "day" },
    ...(empty ? [{ key: "empty:plan", empty: "plan" as const }] : []),
  ];
  if (!rows.length) return { before: layout.before, after: [...top, ...layout.after] };
  return { before: new Map([...layout.before, [0, [...top, ...(layout.before.get(0) ?? [])]]]), after: layout.after };
}

export function todayMarks(layout: RootLayout, rows: Line[], t: DayInTime | undefined): RootLayout {
  track(store.rev);
  const marks = dayTop(withPlanMarks(layout, rows, t), rows, t);
  if (!t) return marks;
  return withNewLine(marks, rows, { adding: ui.adding, asks: weekAsks(store.model, new Date(ui.now)) });
}
