// Which rows of a long list to render: the ones in and near view, with the rest standing in as
// space of their height. Pure arithmetic over the rows' heights (measured, or guessed here until
// they've been seen); inview.svelte.ts keeps the heights and the scroll position.
import { isRow, type Line } from "./outline";

export interface Span {
  /** Rows [from, to) are rendered. */
  from: number;
  to: number;
  /** The space the rows before and after them take (px). */
  above: number;
  below: number;
}

/** The rows that overlap [top - margin, top + height + margin] (`top` kept within the list). */
export function spanOf(heights: readonly number[], top: number, height: number, margin: number): Span {
  const total = heights.reduce((a, b) => a + b, 0);
  const start = Math.max(0, Math.min(top, total - height)) - margin;
  const end = start + height + 2 * margin;
  let from = heights.length;
  let above = total;
  let y = 0;
  for (const [i, h] of heights.entries()) {
    if (from === heights.length && y + h > start) {
      from = i;
      above = y;
    }
    if (y >= end) return { from, to: i, above, below: total - y };
    y += h;
  }
  return { from, to: heights.length, above, below: 0 };
}

/** Where row `i` starts (px). */
export const offsetOf = (heights: readonly number[], i: number): number =>
  heights.slice(0, i).reduce((a, b) => a + b, 0);

// ---- a row's height before it's been seen

const LINE = 19.5;
/** Characters on a line of an entry, about (at the sidebar's width). */
const PER_LINE = 48;

/** A row not seen yet: about how tall it will be, from its text (wrapped, and capped as long
 *  entries are), its notes line and its images. */
export function guess(row: Line): number {
  if (!isRow(row) || row.thread) return 25;
  const e = row.entry;
  const crossPosts = e.filings.size > 1 ? 18 : 0;
  const notes = e.versions > 1 ? 18 : 0;
  return textHeight(e.text) + crossPosts + notes + e.attachments.length * 200;
}

/** Text's height, by text (kept: the rows are guessed again whenever they change). */
const heightOf = new Map<string, number>();
function textHeight(text: string): number {
  let h = heightOf.get(text);
  if (h === undefined) {
    const lines = text.split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / PER_LINE)), 0);
    if (heightOf.size > 20_000) heightOf.clear();
    heightOf.set(text, (h = 6 + Math.min(240, lines * LINE)));
  }
  return h;
}
