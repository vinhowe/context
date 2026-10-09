// S: entries split off into a thread of their own, on the spot, and you go in: the selected entry,
// or a run of them chosen with V (j and k stretch it; Esc lets it go). Like Discord's thread from
// a message, it's named by the first one's first words, a title to edit like any thread's. It's
// filed where they were (the thread they're shown in; at Today, the one thread they're all in, if
// there is one) and they move into it, in one undo.
import { stanceIn, titleOf, type Entry, type Id } from "$shared/model";
import * as act from "./actions";
import { isRow, type Row } from "./outline";
import { firstWords } from "./threadname";
import { outline } from "./selection.svelte";
import { flash } from "./ui.svelte";
import { goInto } from "./view.svelte";

/** V: a run of rows starts at the selected one. */
export function startRange(): void {
  if (outline.selRow) outline.anchor = outline.selRow.key;
}

export function endRange(): void {
  outline.anchor = null;
}

/** The rows S acts on: the run (its top-level rows), or the selected row. */
function chosen(): Row[] {
  const sel = outline.selRow;
  if (!outline.range.size) return sel ? [sel] : [];
  return outline.rows.filter((r): r is Row => isRow(r) && outline.range.has(r.key));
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

export async function splitOff(): Promise<void> {
  const rows = chosen();
  const first = rows[0]?.entry;
  endRange();
  if (!first) return;
  const name = firstWords(titleOf(first)) || "Thread";
  const parent = parentOf(rows);
  const entries = rows.map((r) => ({ id: r.entry.id, stance: parent ? stanceOf(r.entry, parent) : null }));
  const id = await act.splitOff(name, entries, parent);
  await goInto(id);
  flash(`New thread “${name}”, ${String(rows.length)} ${rows.length === 1 ? "entry" : "entries"} in it`);
}

const stanceOf = (e: Entry, thread: Id) => stanceIn(e, thread) ?? null;
