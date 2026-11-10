// Where a new line shows at Today (NewLine.svelte): among the rows of the month, the week or the
// Plan, where o, O or p opened it (linekeys.ts); no add lines otherwise (the user, 2026-11-09:
// "the 'add to' the whole ui sucks"). On Sunday evening, while the week has nothing on it, a line
// under its heading asks for it (weekAsks: the phone pings).
import type { Id } from "$shared/model";
import type { Span } from "$shared/spans";
import { isRow, type Line } from "./lines";
import type { RootLayout, RootMark } from "./rootlayout";
import type { Adding } from "./ui.svelte";

type BufferSection = "month" | "week" | "plan";
const SECTION: Record<Span, BufferSection> = { month: "month", week: "week", day: "plan" };

const headingOf = (rows: readonly Line[], section: BufferSection): number =>
  rows.findIndex((r) => "heading" in r && r.heading === section && !r.folded);

/** Where a section's lines start: under its heading, or for the Plan (it has none) at the top. None
 *  if it isn't shown. */
function startOf(rows: readonly Line[], section: BufferSection): number | undefined {
  const head = headingOf(rows, section);
  return head >= 0 ? head + 1 : section === "plan" ? 0 : undefined;
}

/** The index it shows before: after the row `at` and what's open under it, or before it; first
 *  without one; at the section's end if that row's gone. None if the section isn't shown. */
function lineAt(rows: readonly Line[], { span, at, before }: Adding): number | undefined {
  const section = SECTION[span];
  const start = startOf(rows, section);
  if (start === undefined) return undefined;
  if (!at) return start;
  const k = rows.findIndex((r) => isRow(r) && r.depth === 0 && r.section === section && r.entry.id === at);
  if (k < 0) return rows.findLastIndex((r) => r.section === section) + 1;
  if (before) return k;
  let i = k + 1;
  while (rows[i]?.section === section && (rows[i]?.depth ?? 0) > 0) i++;
  return i;
}

/** The mark shown before row `i`, first there but for a buffer's notes (they stay under its
 *  heading). */
function insert(layout: RootLayout, rows: readonly Line[], i: number, mark: RootMark): RootLayout {
  const before = new Map(layout.before);
  const put = (ms: readonly RootMark[]): RootMark[] => {
    const n = ms.filter((m) => "notes" in m).length;
    return [...ms.slice(0, n), mark, ...ms.slice(n)];
  };
  if (i >= rows.length) return { before, after: put(layout.after) };
  before.set(i, put(before.get(i) ?? []));
  return { before, after: layout.after };
}

/** Without "Nothing planned yet" in that section: the line's there. */
function withoutEmpty(layout: RootLayout, section: BufferSection): RootLayout {
  const keep = (m: RootMark): boolean => !("empty" in m && m.empty === section);
  return {
    before: new Map([...layout.before].map(([i, ms]) => [i, ms.filter(keep)])),
    after: layout.after.filter(keep),
  };
}

/** The new line where it's open, and the week's ask while it asks (and isn't being written). */
export function withNewLine(
  layout: RootLayout,
  rows: readonly Line[],
  { adding, asks }: { adding: Adding | null; asks: boolean },
): RootLayout {
  let out = layout;
  const week = headingOf(rows, "week");
  if (asks && adding?.span !== "week" && week >= 0) out = insert(out, rows, week + 1, { key: "ask:week", ask: "week" });
  const i = adding ? lineAt(rows, adding) : undefined;
  if (!adding || i === undefined) return out;
  return insert(withoutEmpty(out, SECTION[adding.span]), rows, i, { key: `add:${adding.span}`, add: adding.span });
}

/** `entry` into `order` where its line was: after `at`, before it, or first. None when that's the
 *  end, where something new goes anyway. */
export function placedIn(order: readonly Id[], entry: Id, { at, before }: Omit<Adding, "span">): Id[] | undefined {
  const k = at ? order.indexOf(at) : -1;
  const i = k < 0 ? (at ? order.length : 0) : before ? k : k + 1;
  if (i >= order.length) return undefined;
  return [...order.slice(0, i), entry, ...order.slice(i)];
}
