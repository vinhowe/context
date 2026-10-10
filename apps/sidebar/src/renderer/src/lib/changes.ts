// What normal mode changes: moving an entry (m's destination), taking it out of a thread (dd),
// deleting (D), stance (1–5, 0), copying and opening (yy, gx), undo and redo, and captures.
import { assetName } from "@note-agent/hub/protocol";
import { noStanceHome, stanceHome } from "./stance";
import { stanceIn, titleOf, type Draft, type Id, type Stance } from "$shared/model";
import * as act from "./actions";
import * as history from "./history";
import { outline, selectNeighbor } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash } from "./ui.svelte";
import { view } from "./view.svelte";

/** Out of one thread and into another, keeping its stance. */
export async function moveEntryTo(entry: Id, from: Id, to: Id): Promise<void> {
  const e = store.model.get(entry);
  if (!e) return;
  if (outline.selRow?.entry.id === entry) selectNeighbor();
  await act.moveEntry(entry, from, to, stanceIn(e, from) ?? null);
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

/** A capture appended by the main process: remember it so u can take it back. */
export function recordCapture(entry: Id): void {
  const e = store.model.get(entry);
  if (!e) return;
  const applied: Draft[] = [
    { type: "create", data: { entry, text: e.text, attachments: [...e.attachments] } },
    ...[...e.filings.keys()].map((thread): Draft => ({ type: "file", data: { entry, thread } })),
  ];
  history.record("capture", applied, [{ type: "delete", data: { entry } }]);
}

/** s: capture a screen region into the thread on screen, then write its caption. */
export async function capture(): Promise<void> {
  const res = await window.sidebar.capture({ thread: view.current?.id, caption: true });
  if (res.cancelled) flash("Capture cancelled");
  else if (res.entry) recordCapture(res.entry);
}

/** 1–5, 0: the selected entry's stance in the thread it's shown under. */
/** 1–5, 0: the selected row's stance toward the thread it's shown under, or at Today, the one
 *  thread it's in (stance.ts). */
export function setSelectedStance(n: Stance | null): void {
  const r = outline.selRow;
  if (!r || r.thread) return;
  const home = stanceHome(r.entry, r.context, store.model);
  if (!home) {
    flash(noStanceHome(r.entry, store.model), "warn");
    return;
  }
  void act.restance(r.entry.id, home, n);
  flash(n ? `Stance ${n}` : "Stance cleared");
}

export function yank(): void {
  const e = outline.selected;
  if (!e) return;
  window.sidebar.copy(e.text);
  flash("Copied");
}

export function openAsset(): void {
  const a = outline.selected?.attachments[0];
  if (a) window.sidebar.openAsset(assetName(a));
}
