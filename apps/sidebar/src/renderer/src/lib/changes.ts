// What normal mode changes: moving an entry (m's destination), taking it out of a thread (dd),
// deleting (D), stance (1–5, 0), copying and opening (yy, gx), undo and redo, and captures.
import { assetName } from "@note-agent/hub/protocol";
import { imagesIn } from "$shared/imagerefs";
import { newId } from "$shared/ids";
import { titleOf, type Attachment, type Draft, type Id, type Stance } from "$shared/model";
import { hereNow } from "$shared/taskthreads";
import { editCaption } from "./edit";
import * as act from "./actions";
import * as history from "./history";
import { outline, selectNeighbor } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash } from "./ui.svelte";
import { view } from "./view.svelte";

/** Out of one thread and into another (its stance is its own). */
export async function moveEntryTo(entry: Id, from: Id, to: Id): Promise<void> {
  const e = store.model.get(entry);
  if (!e) return;
  if (outline.selRow?.entry.id === entry) selectNeighbor();
  await act.moveEntry(entry, from, to);
  flash(`Moved to ${titleOf(store.model.get(to))}, u to undo`);
}

/** dd: take the selected entry out of the thread it's shown under. */
export async function unfileSelected(): Promise<void> {
  const r = outline.selRow;
  if (!r?.context) {
    flash("Not in a thread", "warn");
    return;
  }
  selectNeighbor();
  await act.unfile(r.entry.id, r.context);
  flash(`Removed from ${titleOf(store.model.get(r.context))}, u to undo`);
}

/** D: delete the selected entry, or the selected thread (anything filed only there moves to
 *  the top level). u brings it back. */
export async function deleteSelected(): Promise<void> {
  const r = outline.selRow;
  if (!r) return;
  const what = r.thread ? `thread “${titleOf(r.entry)}”` : "entry";
  selectNeighbor();
  await act.deleteEntry(r.entry.id, `delete ${what}`);
  flash(`Deleted ${what}, u to undo`);
}

/** u / ⌃r: the outline's own undo history (inside an editor, u is the editor's text undo). */
export async function undoRedo(dir: "undo" | "redo"): Promise<void> {
  const res = await (dir === "undo" ? history.undo() : history.redo());
  if (!res) flash(dir === "undo" ? "Nothing to undo" : "Nothing to redo");
  else if ("blocked" in res) flash(`Can't ${dir} “${res.blocked}”`, "warn");
  else flash(`${dir === "undo" ? "Undid" : "Redid"} ${res.label}`);
}

/** A picture captured (main kept it): an entry of its own, filed in the thread on screen, else
 *  where you are now (the current task's thread); u takes it back. */
export function captured(attachment: Attachment): Id {
  const entry = newId();
  const thread = view.current?.id ?? hereNow(store.model)?.id;
  void history.perform("capture", [
    { type: "create", data: { entry, text: "", attachments: [attachment] } },
    ...(thread ? [{ type: "file", data: { entry, thread } } satisfies Draft] : []),
  ]);
  return entry;
}

/** s: capture a screen region into the thread on screen, then write its caption. */
export async function capture(): Promise<void> {
  const res = await window.sidebar.capture(true);
  if ("attachment" in res) await editCaption(captured(res.attachment));
  else flash("Capture cancelled");
}

/** 1–5, 0: the selected entry's stance in the thread it's shown under. */
/** 1–5, 0: the selected row's stance: the entry's, wherever it's filed (feel.ts). */
export function setSelectedStance(n: Stance | null): void {
  const r = outline.selRow;
  if (!r || r.thread) return;
  void act.setStance(r.entry.id, n);
  flash(n ? `Stance ${n}` : "Stance cleared");
}

export function yank(): void {
  const e = outline.selected;
  if (!e) return;
  window.sidebar.copy(e.text);
  flash("Copied");
}

/** gx: the selected entry's picture, its first (attached, or in its text). */
export function openAsset(): void {
  const e = outline.selected;
  const a = e && (e.attachments[0] ?? imagesIn(e.text)[0]);
  if (a) window.sidebar.openAsset(assetName(a));
}
