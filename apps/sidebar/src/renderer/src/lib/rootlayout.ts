// What sits between Today's lines (its headings are lines: headings.ts), worked out from the rows:
// how many of a section's entries wait for later days, and how to fill an empty plan.
import { SECTIONS, type Line, type Section } from "./outline";

/** What sits between Today's lines: at the end of a section, how many of its entries are waiting
 *  for later days (nothing is hidden without saying so), and how to fill an empty plan. Not
 *  lines: j/k pass over them (the headings are lines: headings.ts). */
export type RootMark =
  | { key: string; waiting: number }
  | { key: string; empty: Section }
  /** Too much planned before a time (dayplan.ts), in amber. */
  | { key: string; over: string }
  /** After the Plan (and Time to start): what C's finder holds, in a line (ChoosingLine.svelte). */
  | { key: string; choose: true }
  /** At the end of the week's aims, and of the Plan, on today and later days: a line to write in
   *  (PlanAdd.svelte). */
  | { key: string; add: Span }
  /** In the log, where it happened (happened.ts): a row of the plan done, or time for an app over. */
  | { key: string; happened: Happened };

/** What an add line puts things on: the day, or its week. */
export type Span = "day" | "week";

export interface Happened {
  /** The day's row it is (one row, once: two may share a title, and a minute). */
  id: string;
  title: string;
  /** Minutes into the day. */
  minute: number;
  /** Time for an app: which, and how long. */
  app?: string;
  length?: number;
}

export interface RootLayout {
  /** Marks shown before a row, by row index. */
  before: Map<number, RootMark[]>;
  after: RootMark[];
}

/** What sits between Today's lines (its headings are lines: headings.ts): at the end of a section,
 *  how many of its entries wait for later days; `kept`: sections that keep their place when
 *  empty (the plan, on today and later days), with a line saying how to fill them. */
const isFolded = (l: Line | undefined): boolean => !!l && "heading" in l && !!l.folded;

export function buildRootLayout(
  rows: Line[],
  waiting: Partial<Record<Section, number>>,
  kept: Section[] = [],
): RootLayout {
  const starts = new Map<Section, number>();
  const filled = new Set<Section>();
  rows.forEach((r, i) => {
    if (r.depth === 0 && r.section && !starts.has(r.section)) starts.set(r.section, i);
    if (r.section && !("heading" in r)) filled.add(r.section);
  });
  const before = new Map<number, RootMark[]>();
  let pending: RootMark[] = [];
  for (const s of SECTIONS) {
    const start = starts.get(s);
    const n = waiting[s] ?? 0;
    const line: RootMark[] = n ? [{ key: `waiting:${s}`, waiting: n }] : [];
    if (start === undefined) continue;
    if (pending.length) before.set(start, pending);
    pending = [
      ...(!filled.has(s) && kept.includes(s) && !isFolded(rows[start]) ? [{ key: `empty:${s}`, empty: s }] : []),
      ...line,
    ];
  }
  return { before, after: pending };
}
