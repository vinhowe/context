// Section headings as lines (at glance, and in the threads and pins views): j/k stop on them, and
// they fold their section (za, h and l, or a click; sections.svelte.ts). A section has its heading
// when it has rows, is folded, keeps its place empty (glance's five), or has things waiting. At
// glance a heading is its thread's name, saying how much is in it (glance.ts).
import type { Said } from "./glance";
import { SECTIONS, type Line, type Section } from "./outline";

/** A section's heading, as a line (`folded`: how much is in it, folded). */
export interface HeadingLine {
  key: string;
  depth: 0;
  visualDepth: number;
  expanded: boolean;
  section: Section;
  heading: Section;
  folded?: number;
  /** At glance: its thread's name, and how much is in it. */
  said?: Said;
}

const headingLine = (s: Section, folded: number | undefined, said: Said | undefined): HeadingLine => ({
  key: `section:${s}`,
  depth: 0,
  visualDepth: 0,
  expanded: folded === undefined,
  section: s,
  heading: s,
  ...(folded !== undefined ? { folded } : {}),
  ...(said ? { said } : {}),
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
    said?: Partial<Record<Section, Said>>;
  },
): Line[] {
  const { runs, loose } = bySection(rows);
  const out: Line[] = [];
  for (const s of SECTIONS) {
    const run = runs.get(s) ?? [];
    const f = o.folded[s];
    if (run.length || f || o.kept.includes(s) || o.waiting[s]) out.push(headingLine(s, f, o.said?.[s]), ...run);
  }
  return [...out, ...loose];
}
