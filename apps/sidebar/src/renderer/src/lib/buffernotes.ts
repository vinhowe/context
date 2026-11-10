// The notes of the day's, the week's and the month's buffers (buffers.ts in shared), under their
// headings at Today: free text, nothing read out of it. b in one of those sections (or on its
// heading) writes them in place; saved for the first time, they make the buffer. One undo.
import { bufferFor, bufferOf, type Span } from "$shared/buffers";
import { newId } from "$shared/ids";
import { bodyOf, withBody, type Draft } from "$shared/model";
import * as act from "./actions";
import { keepEdit } from "./drafts";
import { editBody } from "./edit";
import { perform } from "./history";
import { SPAN_OF } from "./rootlayout";
import { outline } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash, focusRoot, ui } from "./ui.svelte";
import { view } from "./view.svelte";

/** The span's notes for the day on screen. */
export const notesOf = (span: Span, day: string): string => bodyOf(bufferOf(store.model, span, day));

/** b: in a thread, its notes; at Today, in the Plan, This week or This month, theirs. */
export function editNotes(): void {
  if (view.current) return editBody();
  const section = outline.selLine?.section;
  const span = (section ? SPAN_OF[section] : undefined) ?? (view.part === "log" ? undefined : view.part);
  if (!span) {
    flash("[[b]] writes the notes of the day, the week or the month: on one of them", "warn");
    return;
  }
  writeNotes(span, view.date);
}

/** The span's notes for that day, open to write in. */
export function writeNotes(span: Span, day: string): void {
  ui.editing = { kind: "buffer", id: bufferOf(store.model, span, day)?.id ?? newId(), span, day };
}

/** The notes as written so far, kept as the buffer's whole text (so a restart saves them, drafts.ts);
 *  a buffer not made yet keeps nothing. */
export function keepBufferDraft(notes: string): void {
  const e = ui.editing;
  const has = e?.kind === "buffer" ? store.model.get(e.id) : undefined;
  if (has) keepEdit({ id: has.id, text: withBody(has, notes) });
}

/** The buffer's notes saved: its thread's, made now if it has none (and there's something to keep). */
export async function saveBufferNotes(notes: string): Promise<void> {
  const e = ui.editing;
  ui.editing = null;
  keepEdit(null);
  focusRoot();
  if (e?.kind !== "buffer") return;
  const has = bufferOf(store.model, e.span, e.day);
  if (has) {
    const text = withBody(has, notes);
    if (text !== has.text) await act.editText(has.id, text);
    return;
  }
  if (!notes.trim()) return;
  const { drafts } = bufferFor(store.model, e.span, e.day);
  const named = drafts.map((d): Draft =>
    d.type === "create" ? { ...d, data: { ...d.data, text: `${d.data.text}\n\n${notes.trim()}` } } : d,
  );
  await perform("notes", named);
  flash("Notes kept, u to undo");
}
