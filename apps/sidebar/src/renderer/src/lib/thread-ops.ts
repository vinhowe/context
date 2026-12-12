// Shared thread mutations used by the Command Palette, Switcher row actions, and :ex commands.
import { titleOf, type Entry } from "$shared/model";
import { renaming, unnaming } from "$shared/titles";
import * as act from "./actions";
import { copyPlain } from "./copy";
import { store } from "./store.svelte";
import { flash } from "./ui.svelte";
import { leave, view } from "./view.svelte";

/** Whether `thread` is a user-created thread that can be renamed, merged, or deleted. */
export function canModifyThread(thread: Entry | undefined): thread is Entry {
  return !!thread && !thread.deleted && !store.model.buffers.has(thread.id);
}

/** Delete a thread (leaving to Today if it's currently open), with an undoable toast. */
export async function deleteThreadEntry(thread: Entry): Promise<void> {
  if (!canModifyThread(thread)) return;
  const title = titleOf(thread);
  if (view.current?.id === thread.id) leave();
  await act.deleteEntry(thread.id, `delete thread “${title}”`);
  flash(copyPlain("sidebar.thread.deleted", { title }), { toast: true, undo: true });
}

/** Rename a thread (guarding against date buffers). */
export async function renameThreadEntry(thread: Entry, nextName: string): Promise<boolean> {
  const trimmed = nextName.trim();
  if (!trimmed) return false;
  if (store.model.buffers.has(thread.id)) {
    flash("Its name is its date's", "warn");
    return false;
  }
  await act.rename(renaming(thread, trimmed));
  flash(copyPlain("sidebar.thread.renamed", { title: trimmed }));
  return true;
}

/** Clear an entry's explicit title (demoting it back to a plain bullet, keeping its words). */
export async function clearThreadTitle(thread: Entry): Promise<boolean> {
  if (!canModifyThread(thread) || !thread.title) return false;
  const drafts = unnaming(thread);
  if (!drafts.length) return false;
  await act.rename(drafts);
  flash(copyPlain("sidebar.thread.unnamed"));
  return true;
}

/** Toggle a thread between open and finished. */
export async function toggleFinishThread(thread: Entry): Promise<void> {
  if (thread.state === "resolved") {
    await act.reopen(thread.id);
    flash("Opened");
  } else {
    await act.resolve(thread.id, "done");
    flash("Finished");
  }
}

/** Mark a thread as let go. */
export async function letGoThread(thread: Entry): Promise<void> {
  await act.resolve(thread.id, "let_go");
  flash("Let go");
}

/** Toggle privacy on a thread. */
export async function togglePrivateThread(thread: Entry): Promise<void> {
  const on = !store.model.privacy.has(thread.id);
  await act.setPrivate(thread.id, on);
  if (on) {
    const label = store.model.privacy.genericLabel(store.model, thread.id);
    flash(copyPlain("sidebar.thread.private_on", { label }), { toast: true, undo: true });
  } else {
    flash(copyPlain("sidebar.thread.private_off"), { toast: true, undo: true });
  }
}
