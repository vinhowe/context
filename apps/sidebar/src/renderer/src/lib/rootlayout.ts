// What sits between the lines of a view of sections (the threads view, the log; its headings are
// lines: headings.ts), worked out from the rows: how many of a section's entries wait for later
// days, at its end, so nothing is hidden without saying so. Not lines: j/k pass over them.
import { SECTIONS, type Line, type Section } from "./outline";

export interface RootMark {
  key: string;
  waiting: number;
}

export interface RootLayout {
  /** Marks shown before a row, by row index. */
  before: Map<number, RootMark[]>;
  after: RootMark[];
}

export function buildRootLayout(rows: Line[], waiting: Partial<Record<Section, number>>): RootLayout {
  const starts = new Map<Section, number>();
  rows.forEach((r, i) => {
    if (r.depth === 0 && r.section && !starts.has(r.section)) starts.set(r.section, i);
  });
  const before = new Map<number, RootMark[]>();
  let pending: RootMark[] = [];
  for (const s of SECTIONS) {
    const start = starts.get(s);
    const n = waiting[s] ?? 0;
    if (start === undefined) continue;
    if (pending.length) before.set(start, pending);
    pending = n ? [{ key: `waiting:${s}`, waiting: n }] : [];
  }
  return { before, after: pending };
}
