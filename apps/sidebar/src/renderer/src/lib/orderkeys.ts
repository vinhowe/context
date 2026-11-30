// J K on any row in a thread (at root or nested inside an open fold): the selected entry down or
// up among its visible siblings, putting its parent thread in your order from then on
// (threadorder.ts in shared), with no days or sittings among its rows; one undo each. :bytime
// puts it back in the order things were written. A day's, week's or month's thread is a thread
// like any (docs/day-threads.md): its order is the one its lines are in.
import type { Id } from "$shared/model";
import { movedIn } from "$shared/threadorder";
import { threadHere } from "./glancekeys";
import { perform } from "./history";
import { reorderThreadOf, shownSiblings } from "./reorder";
import { keepSelected, outline } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash } from "./ui.svelte";
import { view } from "./view.svelte";

/** The thread's entries, in its order. */
export const orderOf = (thread: Id): Id[] => view.seen.inOrder(thread, view.seen.members(thread)).map((e) => e.id);

/** `entry` down or up among the thread's entries that are `shown`. */
async function reorder(thread: Id, shown: readonly Id[], entry: Id, by: 1 | -1): Promise<void> {
  const all = orderOf(thread);
  const next = movedIn(all, shown, entry, by);
  if (!next) return;
  await keepSelected(() => perform("move", [{ type: "order", data: { thread, order: next } }]));
}

/** J / K: move the selected row down or up among its siblings in its parent thread (at any depth). */
export async function moveInThread(by: 1 | -1): Promise<void> {
  const r = outline.selRow;
  if (!r) return;
  const root = threadHere();
  const thread = reorderThreadOf(r, root);
  if (!thread && !root) return;
  if (outline.found) {
    flash("A filter shows things as written: clear it to move them", "warn");
    return;
  }
  if (!thread) {
    flash("[[J]] and [[K]] move a thread's rows", "warn");
    return;
  }
  const shown = shownSiblings(outline.rows, r);
  await reorder(thread, shown, r.entry.id, by);
}

/** :bytime: the selected nested row's parent thread (if in your order) or the thread on screen
 *  back in the order things were written. */
export async function byTimeCommand(): Promise<void> {
  const root = threadHere();
  const here = reorderThreadOf(outline.selRow, root);
  const thread = here && store.model.orders.of(here) ? here : root;
  if (!thread || !store.model.orders.of(thread)) {
    flash("It's in the order things were written already");
    return;
  }
  await perform("by time", [{ type: "order", data: { thread, order: [] } }]);
  flash("In the order things were written, u to undo");
}
