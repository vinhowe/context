// Today's lists that show five at a time (today.ts): Suggested's threads active lately, and
// Unsorted. Under each, a line for the rest that shows five more each time it's opened (l, ↵, za,
// or a click) and folds them back to five (h, zM, or its "fewer"; with all shown, ↵, za or a click
// too). Each day starts again at five. Not an entry, so keys about entries pass it by.
import type { Id } from "$shared/model";
import { isRow, type Line } from "./outline";
import type { DayParts } from "./today";

/** How many each list shows at first, and how many more each time. */
export const MORE_STEP = 5;

/** The lists that show five at a time. */
export type MoreSection = "suggested" | "unsorted";
const MORE_SECTIONS: MoreSection[] = ["suggested", "unsorted"];

/** How much of a list is left out (`more`), and whether more than five are shown. */
export interface Rest {
  more: number;
  expanded: boolean;
}

/** The line for a list's rest. */
export interface MoreLine {
  key: string;
  depth: 0;
  expanded: boolean;
  section: MoreSection;
  more: number;
}

/** The rows with each list's "more" line after its last row (if anything's left out, or it can
 *  fold back). */
export function withMore(rows: readonly Line[], rests: Partial<Record<MoreSection, Rest>>): Line[] {
  let out = [...rows];
  for (const section of MORE_SECTIONS) {
    const rest = rests[section];
    if (!rest || (!rest.more && !rest.expanded)) continue;
    const last = out.findLastIndex((r) => isRow(r) && r.section === section);
    if (last < 0) continue;
    let end = last + 1;
    while (out[end]?.depth) end++; // past an open fold's rows
    const line: MoreLine = { key: `${section}/more`, depth: 0, expanded: rest.expanded, section, more: rest.more };
    out = [...out.slice(0, end), line, ...out.slice(end)];
  }
  return out;
}

/** How much of a list of `total` is left out when `shown` show. */
export const restOf = (total: number, shown: number): Rest => ({
  more: Math.max(0, total - shown),
  expanded: shown > MORE_STEP && total > MORE_STEP,
});

/** Suggested's threads active lately: offers, not asking (arriving at the day passes them by). */
export const offered = (day: DayParts): ReadonlySet<Id> =>
  new Set(day.suggested.filter((s) => "lately" in s).map((s) => s.entry));
