// Editing in place: the selected entry where it sits in the outline, or the thread's notes. One
// editor is open at a time (ui.editing). j/k past its edge save and carry on in the next row
// that way (any row, over headings; a new row too: newrow.ts), so the outline edits like one vim
// buffer, as Logseq's vim mode does: Esc goes back to moving between rows.
import { sidebar } from "$lib/ipc";
import { tick } from "svelte";
import { withBody, type Entry, type Id } from "$shared/model";
import { editableText } from "$shared/titles";
import * as act from "./actions";
import { keepEdit } from "./drafts";
import { enterSection } from "./outline-commands";
import { enterGroup } from "./goto";
import { isDaySection, isDirectorySection, isGroup, isRow, type Row } from "./outline";
import { enterPin } from "./entry-commands";
import { outline, selectEntry } from "./selection.svelte";
import { toggleFold } from "./folding";
import { store } from "./store.svelte";
import { focusComposer, focusRoot, ui } from "./ui.svelte";
import { switchTo, view } from "./view.svelte";

/** i / a: edit the selected row where it is (a thread row edits that thread's title and notes).
 *  With nothing to edit, write a new entry instead. */
export function editRow(insert: "start" | "end" | false, cursor?: "start" | "end"): void {
  if (isGroup(outline.selLine)) return;
  const r = outline.selRow;
  if (!r) focusComposer();
  else if (ui.writing.includes(r.entry.id)) {
    // Being written in its own window: one place edits it at a time.
    sidebar.openWriting(r.entry.id);
  } else ui.editing = { kind: "entry", key: r.key, id: r.entry.id, insert, cursor };
}

const isDirectoryRow = (r: Row | undefined): boolean => !!r && isDirectorySection(r.section);

/** ↵: on containers/index rows (glance headings, cross-post groups, pins, Recent/By area),
 *  enter or toggle; on any outline bullet (leaf, parent, or named), edit in place. Use gd / ⌘. to
 *  zoom into a bullet as the new parent. */
export function enterSelected(): void {
  const r = outline.selRow;
  const line = outline.selLine;
  if (line && "heading" in line && isDaySection(line.heading)) {
    enterSection(line.heading); // glance's heading: into its thread
    return;
  }
  if (isGroup(line)) {
    void enterGroup(line);
    return;
  }
  if (line && !r) {
    toggleFold();
    return;
  }
  if (enterPin(r)) return;
  if (isDirectoryRow(r) && r) switchTo(r.entry.id);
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

/** The entry being edited, if it's one already written (not a new row: newrow.ts). */
const edited = (): Entry | undefined => (ui.editing && "id" in ui.editing ? store.model.get(ui.editing.id) : undefined);

/** The notes edited (the thread's text after its name): saved with the name as it was. */
export async function saveNotes(notes: string): Promise<void> {
  const target = edited();
  ui.editing = null;
  keepEdit(null);
  focusRoot();
  if (!target) return;
  const next = withBody(target, notes);
  if (next !== target.text) await act.editText(target.id, next);
}

export async function saveEdit(text: string): Promise<void> {
  const target = edited();
  ui.editing = null;
  keepEdit(null);
  focusRoot();
  if (!target) return;
  const isBuffer = store.model.buffers.has(target.id);
  if (text !== editableText(target, isBuffer)) await act.editText(target.id, text, { syncTitle: true });
}

/** An edit in place, as typed so far (drafts.ts keeps it, so a restart doesn't lose it): the
 *  entry's whole text, so a thread's notes keep its name with them. */
export function keepEditing(text: string): void {
  const e = ui.editing;
  const target = e?.kind === "body" ? store.model.get(e.id) : undefined;
  if (e && "id" in e) keepEdit({ id: e.id, text: target ? withBody(target, text) : text });
}

export function cancelEdit(): void {
  ui.editing = null;
  keepEdit(null);
  focusRoot();
}

/** The next row past line `from` that way that can be edited here: any entry or thread row,
 *  over headings and the like (not one open in a writing window). */
export function editableFrom(from: number, dir: 1 | -1): Row | undefined {
  const rows = outline.rows;
  for (let i = from + dir; i >= 0 && i < rows.length; i += dir) {
    const line = rows[i];
    if (isRow(line) && !ui.writing.includes(line.entry.id)) return line;
  }
  return undefined;
}

/** Is there a row to carry on into that way? If not, j/k stay plain vim. */
export const hasNeighbor = (dir: 1 | -1): boolean => !!editableFrom(outline.selIndex, dir);

/** Editing `row`, in normal mode, come to from above (its start) or below (its end). */
export function editInto(row: Row, dir: 1 | -1): void {
  outline.selectedKey = row.key;
  ui.editing = { kind: "entry", key: row.key, id: row.entry.id, insert: false, cursor: dir > 0 ? "start" : "end" };
}

/** j/k past an entry's edge while editing: carry on editing the next row that way, so the
 *  outline edits like one vim buffer. */
export function handoff(dir: 1 | -1): void {
  const next = editableFrom(outline.selIndex, dir);
  if (next) editInto(next, dir);
}
