// Editing in place: the selected entry where it sits in the outline, or the thread's notes. One
// editor is open at a time (ui.editing). j/k past its edge save and carry on in the neighbor,
// so a thread edits like one vim buffer.
import { tick } from "svelte";
import { withBody, type Id } from "$shared/model";
import * as act from "./actions";
import { keepEdit } from "./drafts";
import { enterSection } from "./glancekeys";
import { isDaySection, isRow } from "./outline";
import { nameLater } from "./pedals";
import { enterPin } from "./pinkeys";
import { outline, selectEntry } from "./selection.svelte";
import { toggleFold } from "./folding";
import { store } from "./store.svelte";
import { focusComposer, focusRoot, ui } from "./ui.svelte";
import { switchTo, view } from "./view.svelte";

/** i / a: edit the selected row where it is (a thread row edits that thread's title and notes).
 *  With nothing to edit, write a new entry instead. */
export function editRow(insert: "start" | "end" | false, cursor?: "start" | "end"): void {
  const r = outline.selRow;
  const line = outline.selLine;
  // On a task's line: name it (pedals.ts).
  if (line && "task" in line) nameLater(line.task.task);
  else if (!r) focusComposer();
  else if (ui.writing.includes(r.entry.id)) {
    // Being written in its own window: one place edits it at a time.
    window.sidebar.openWriting(r.entry.id);
  } else ui.editing = { kind: "entry", key: r.key, id: r.entry.id, insert, cursor };
}

/** ↵: into a thread row; on an entry, append to it. In the pins view, into the pin's thread. On
 *  By area's quiet line, open or fold it. */
export function enterSelected(): void {
  const r = outline.selRow;
  const line = outline.selLine;
  if (line && "heading" in line && isDaySection(line.heading)) {
    void enterSection(line.heading); // glance's heading: into its thread
    return;
  }
  if (line && !r) {
    toggleFold();
    return;
  }
  if (enterPin(r)) return;
  if (r?.thread) switchTo(r.entry.id);
  else editRow("end");
}

/** b: the notes of the thread on screen. */
export function editBody(): void {
  if (view.current) ui.editing = { kind: "body", id: view.current.id };
}

/** A capture's caption: its entry, selected and open for writing (at Today, in the day's log if
 *  it isn't in the day's thread). */
export async function editCaption(entry: Id): Promise<void> {
  ui.overlay = null;
  const rowOf = () => outline.rows.filter(isRow).find((x) => x.entry.id === entry);
  if (!rowOf() && !view.id && !view.over) {
    view.over = "log";
    await tick();
  }
  selectEntry(entry);
  const r = rowOf();
  if (r) ui.editing = { kind: "entry", key: r.key, id: entry, insert: "start" };
}

/** The notes edited (the thread's text after its name): saved with the name as it was. */
export async function saveNotes(notes: string): Promise<void> {
  const target = ui.editing && store.model.get(ui.editing.id);
  if (!target) return saveEdit(notes);
  await saveEdit(withBody(target, notes));
}

export async function saveEdit(text: string): Promise<void> {
  const target = ui.editing && store.model.get(ui.editing.id);
  ui.editing = null;
  keepEdit(null);
  focusRoot();
  if (target && text !== target.text) await act.editText(target.id, text);
}

/** An edit in place, as typed so far (drafts.ts keeps it, so a restart doesn't lose it): the
 *  entry's whole text, so a thread's notes keep its name with them. */
export function keepEditing(text: string): void {
  const e = ui.editing;
  const target = e?.kind === "body" ? store.model.get(e.id) : undefined;
  if (e) keepEdit({ id: e.id, text: target ? withBody(target, text) : text });
}

export function cancelEdit(): void {
  ui.editing = null;
  keepEdit(null);
  focusRoot();
}

/** Is there an entry (not a thread row) to carry on into that way? If not, j/k stay plain vim. */
export function hasNeighbor(dir: 1 | -1): boolean {
  const next = outline.rows[outline.selIndex + dir];
  return isRow(next) && !next.thread;
}

/** j/k past an entry's edge while editing: carry on editing the neighbor (in normal mode). */
export function handoff(dir: 1 | -1): void {
  const next = outline.rows[outline.selIndex + dir];
  if (!next) return;
  outline.selectedKey = next.key;
  if (isRow(next) && !next.thread)
    ui.editing = { kind: "entry", key: next.key, id: next.entry.id, insert: false, cursor: dir > 0 ? "start" : "end" };
}
