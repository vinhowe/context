// Suggested's threads active lately (today.ts): the first five, and a line for the rest that
// shows five more each time it's opened (l, ↵, za, or a click) and folds them back to five (h,
// zM, or its "fewer"; with all shown, ↵, za or a click too). Not an entry, so keys about entries
// pass it by.
import type { Id } from "$shared/model";
import { isRow, type Line, type Section } from "./outline";
import type { DayParts } from "./today";

/** How many threads active lately Suggested shows at first, and how many more each time. */
export const LATELY_STEP = 5;

/** The line for the rest (`more`: how many are left out; `expanded`: more than five shown). */
export interface MoreLine {
  key: string;
  depth: 0;
  expanded: boolean;
  section: Section;
  more: number;
}

const MORE = "suggested/more";

/** The rows with Suggested's "more" line after its last row (`more`: how many are left out;
 *  `expanded`: more than five are shown, so it can fold them back). */
export function withMore(rows: readonly Line[], more: number, expanded: boolean): Line[] {
  if (!more && !expanded) return [...rows];
  const last = rows.findLastIndex((r) => isRow(r) && r.section === "suggested");
  if (last < 0) return [...rows];
  let end = last + 1;
  while (rows[end]?.depth) end++; // past an open fold's rows
  const line: MoreLine = { key: MORE, depth: 0, expanded, section: "suggested", more };
  return [...rows.slice(0, end), line, ...rows.slice(end)];
}

/** Suggested's threads active lately: offers, not asking (arriving at the day passes them by). */
export const offered = (day: DayParts): ReadonlySet<Id> =>
  new Set(day.suggested.filter((s) => "lately" in s).map((s) => s.entry));
