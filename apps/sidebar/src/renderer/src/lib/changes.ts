// What normal mode changes: moving an entry (m's destination), taking it out of a thread (dd),
// deleting (D), stance (1–5, 0), copying and opening (yy, gx), undo and redo, and captures.
import { sidebar } from "$lib/ipc";
import { assetName } from "@context/hub/protocol";
import { imagesIn } from "$shared/imagerefs";
import { newId } from "$shared/ids";
import { titleOf, type Attachment, type Draft, type Id, type Stance } from "$shared/model";
import { hereNow } from "$shared/taskthreads";
import { editCaption } from "./edit";
import * as act from "./actions";
import * as history from "./history";
import { isDirectorySection, type Row } from "./outline";
import { outline, selectNeighbor } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash } from "./ui.svelte";
import { view } from "./view.svelte";

/** Out of one thread and into another (its stance is its own). */
async function moveEntryTo(entry: Id, from: Id, to: Id): Promise<void> {
  const e = store.model.get(entry);
  if (!e) return;
  if (outline.selRow?.entry.id === entry) selectNeighbor();
  await act.moveEntry(entry, from, to);
  flash(`Moved to ${titleOf(store.model.get(to))}`, { toast: true, undo: true });
}

/** Batch m: move one or more entries out of their shown threads and into `to` in one atomic undo. */
export async function moveEntriesTo(items: readonly { id: Id; from: Id }[], to: Id): Promise<void> {
  if (items.length === 1 && items[0]) return moveEntryTo(items[0].id, items[0].from, to);
  const drafts: Draft[] = [];
  for (const { id, from } of items) {
    if (id === to || from === to) continue;
    const e = store.model.get(id);
    if (!e) continue;
    if (!e.filings.has(to)) drafts.push({ type: "file", data: { entry: id, thread: to } });
    drafts.push({ type: "unfile", data: { entry: id, thread: from } });
  }
  if (!drafts.length) return;
  selectNeighbor();
  await history.perform("move", drafts);
  flash(`Moved ${String(items.length)} to ${titleOf(store.model.get(to))}`, { toast: true, undo: true });
}

/** dd: take the selected row(s) out of the thread(s) they're shown under. One undo. */
export async function unfileSelected(target?: readonly Row[]): Promise<void> {
  const rows = target ?? outline.selectedRoots;
  const filed = rows.filter((r): r is Row & { context: Id } => !!r.context);
  if (!filed.length) {
    flash("Not in a thread", "warn");
    return;
  }
  selectNeighbor();
  const drafts: Draft[] = filed.map((r) => ({ type: "unfile", data: { entry: r.entry.id, thread: r.context } }));
  await history.perform("remove from thread", drafts);
  const label =
    filed.length === 1 && filed[0]
      ? `Removed from ${titleOf(store.model.get(filed[0].context))}`
      : `Removed ${String(filed.length)}`;
  flash(label, { toast: true, undo: true });
}

/** D: delete the selected row(s) (or threads). One atomic undo; u brings them back. */
export async function deleteSelected(target?: readonly Row[]): Promise<void> {
  const rows = target ?? outline.selectedRoots;
  if (!rows.length) return;
  const ids = [...new Set(rows.map((r) => r.entry.id))];
  const first = rows[0];
  const what =
    ids.length === 1 && first
      ? first.thread
        ? `thread “${titleOf(first.entry)}”`
        : "entry"
      : `${String(ids.length)} entries`;
  selectNeighbor();
  await history.perform(
    `delete ${what}`,
    ids.map((entry) => ({ type: "delete", data: { entry } })),
  );
  flash(`Deleted ${what}`, { toast: true, undo: true });
}

/** u / ⌃r: the outline's own undo history (inside an editor, u is the editor's text undo). */
export async function undoRedo(dir: "undo" | "redo"): Promise<void> {
  const res = await (dir === "undo" ? history.undo() : history.redo());
  if (!res) flash(dir === "undo" ? "Nothing to undo" : "Nothing to redo");
  else if ("blocked" in res) flash(`Can't ${dir} “${res.blocked}”`, { toast: true, tone: "warn" });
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
  const res = await sidebar.capture(true);
  if ("attachment" in res) await editCaption(captured(res.attachment));
  else flash("Capture cancelled");
}

/** 1–5, 0: set or clear stance on all selected outline bullets (leaves AND parents, excluding
 *  directory index rows in Recent / By area / Largest). One atomic undo. */
export function setSelectedStance(n: Stance | null, target?: readonly Row[]): void {
  const rows = (target ?? outline.selectedRoots).filter((r) => !(r.depth === 0 && isDirectorySection(r.section)));
  const ids = [...new Set(rows.map((r) => r.entry.id))];
  if (!ids.length) return;
  void history.perform(
    "stance",
    ids.map((entry) => ({ type: "feel", data: { entry, stance: n } })),
  );
  flash(n ? `Stance ${n}` : "Stance cleared");
}

export function yank(target?: readonly Row[]): void {
  const rows = target ?? outline.selectedRoots;
  if (!rows.length) return;
  sidebar.copy(rows.map((r) => r.entry.text).join("\n"));
  flash(rows.length === 1 ? "Copied" : `Copied ${String(rows.length)}`);
}

/** gx: the selected entry's picture, its first (attached, or in its text). */
export function openAsset(): void {
  const e = outline.selected;
  const a = e && (e.attachments[0] ?? imagesIn(e.text)[0]);
  if (a) sidebar.openAsset(assetName(a));
}
