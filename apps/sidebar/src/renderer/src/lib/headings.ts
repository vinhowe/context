// Section headings as lines (at Today, and in the threads and pins views): j/k stop on them, and
// they fold their section (za, ↵, h and l, or a click; sections.svelte.ts). A section has its
// heading when it has rows, is folded, keeps its place empty (the week, the month), or has things
// waiting. The day's Plan has none (the user, 2026-11-10: "why do we have a 'plan' header in
// today?"): Today is the day's own thread, and its header says the day.
import { SECTIONS, type Line, type Section } from "./outline";

/** A section's heading, as a line (`folded`: how much is in it, folded). */
export interface HeadingLine {
  key: string;
  depth: 0;
  expanded: boolean;
  section: Section;
  heading: Section;
  folded?: number;
}

const headingLine = (s: Section, folded: number | undefined): HeadingLine => ({
  key: `section:${s}`,
  depth: 0,
  expanded: !folded,
  section: s,
  heading: s,
  ...(folded ? { folded } : {}),
});

/** The rows of each section, in order (and any in none). */
function bySection(rows: readonly Line[]): { runs: Map<Section, Line[]>; loose: Line[] } {
  const runs = new Map<Section, Line[]>();
  const loose: Line[] = [];
  for (const r of rows) {
    const run = r.section ? (runs.get(r.section) ?? []) : loose;
    if (r.section) runs.set(r.section, run);
    run.push(r);
  }
  return { runs, loose };
}

/** The rows with each section's heading before them, in the sections' order. */
export function withHeadings(
  rows: readonly Line[],
  o: {
    folded: Partial<Record<Section, number>>;
    kept: readonly Section[];
    waiting: Partial<Record<Section, number>>;
  },
): Line[] {
  const { runs, loose } = bySection(rows);
  const out: Line[] = [];
  for (const s of SECTIONS) {
    const run = runs.get(s) ?? [];
    const f = o.folded[s];
    if (s === "plan") out.push(...run);
    else if (run.length || f || o.kept.includes(s) || o.waiting[s]) out.push(headingLine(s, f), ...run);
  }
  return [...out, ...loose];
}
