// S: entries split off into a thread of their own, on the spot, and you go in: the selected entry,
// or a run of them chosen with V (j and k stretch it; Esc lets it go). Like Discord's thread from
// a message, it's named by the first one's first words, a title to edit like any thread's. It's
// filed where they were (the thread they're shown in; at Today, the one thread they're all in, if
// there is one) and they move into it, in one undo.
import { titleOf, type Id } from "$shared/model";
import * as act from "./actions";
import type { Row } from "./outline";
import { firstWords } from "./threadname";
import { outline } from "./selection.svelte";
import { swapTreeAnchor } from "./tree-selection";
import { flash } from "./ui.svelte";
import { switchTo } from "./view.svelte";

/** V: toggle VISUAL selection at the selected row (any nesting depth). */
export function toggleRange(): void {
  if (outline.anchor !== null || outline.toggledKeys.length > 0) {
    outline.anchor = null;
    outline.toggledKeys = [];
  } else if (outline.selRow) {
    outline.anchor = outline.selRow.key;
  }
}

export function endRange(): void {
  outline.anchor = null;
  outline.toggledKeys = [];
}

/** o in VISUAL mode (exact Vim proper): swap cursor and anchor so either end can be extended. */
export function swapRangeEnd(): void {
  const swapped = swapTreeAnchor(outline.anchor, outline.selectedKey);
  if (!swapped) return;
  outline.anchor = swapped.anchor;
  outline.selectedKey = swapped.selectedKey;
}

/** Where the new thread goes: the thread the rows are shown in, else the one they're all in. */
function parentOf(rows: readonly Row[]): Id | null {
  const shownIn = new Set(rows.map((r) => r.context));
  const [only] = shownIn;
  if (shownIn.size === 1 && only) return only;
  if (only !== null || shownIn.size !== 1) return null;
  const ins = rows.map((r) => [...r.entry.filings.keys()]);
  const first = ins[0]?.[0];
  return first && ins.every((t) => t.length === 1 && t[0] === first) ? first : null;
}

export async function splitOff(target?: readonly Row[]): Promise<void> {
  const rows = target ?? outline.selectedRoots;
  const first = rows[0]?.entry;
  endRange();
  if (!first) return;
  const name = firstWords(titleOf(first)) || "Thread";
  const parent = parentOf(rows);
  const id = await act.splitOff(
    name,
    rows.map((r) => r.entry.id),
    parent,
  );
  switchTo(id);
  flash(`New thread “${name}”, ${String(rows.length)} ${rows.length === 1 ? "entry" : "entries"} in it`);
}
