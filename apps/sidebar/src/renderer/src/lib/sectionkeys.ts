// Moving by section, and folding them (sections.svelte.ts): } and { go to the next and previous
// section's first row (as vim moves by paragraph), zf folds the section the selection is in, and a
// heading or a chip in the summary line (SectionChips.svelte) opens one and goes to it.
import { tick } from "svelte";
import { isRow, SECTIONS, type Line, type Section } from "./outline";
import { moveTo, outline } from "./selection.svelte";
import { folds } from "./sections.svelte";
import { flash } from "./ui.svelte";

/** Where each section starts among the rows: its first top-level line. */
function starts(rows: readonly Line[]): { section: Section; at: number }[] {
  const out: { section: Section; at: number }[] = [];
  rows.forEach((r, at) => {
    if (r.depth === 0 && r.section && out.at(-1)?.section !== r.section) out.push({ section: r.section, at });
  });
  return out;
}

/** }: the next section's first row; {: this section's first row, or if on it, the one before's. */
export function jumpSection(dir: 1 | -1): void {
  const all = starts(outline.rows);
  const sel = outline.selIndex;
  const target = dir > 0 ? all.find((s) => s.at > sel) : all.findLast((s) => s.at < sel);
  if (target) moveTo(target.at);
  else flash(dir > 0 ? "The last section" : "The first section");
}

/** zf: fold the section the selection is in (it moves on to the next section, or the one before). */
export function foldSection(): void {
  const s = outline.selLine?.section;
  if (!s) return;
  const all = starts(outline.rows);
  const i = all.findIndex((x) => x.section === s);
  const next = all[i + 1] ?? all[i - 1];
  if (next) outline.selectedKey = outline.rows[next.at]?.key ?? null;
  folds.set(s, true);
}

/** A heading clicked: fold it, or open it. */
export function toggleSection(s: Section): void {
  if (folds.has(s)) void openSection(s);
  else folds.set(s, true);
}

/** Open a section (if folded) and go to its first row. */
export async function openSection(s: Section): Promise<void> {
  folds.set(s, false);
  await tick();
  const at = starts(outline.rows).find((x) => x.section === s)?.at;
  if (at !== undefined) moveTo(at);
}

/** Each section on screen with how much is in it (top-level rows; a folded one, what it holds),
 *  in Today's order. */
export function sectionCounts(
  rows: readonly Line[],
  folded: Partial<Record<Section, number>>,
): { s: Section; n: number }[] {
  const counts = new Map<Section, number>();
  for (const r of rows)
    if (isRow(r) && r.depth === 0 && r.section) counts.set(r.section, (counts.get(r.section) ?? 0) + 1);
  return SECTIONS.map((s) => ({ s, n: counts.get(s) ?? folded[s] ?? 0 })).filter((c) => c.n > 0);
}
