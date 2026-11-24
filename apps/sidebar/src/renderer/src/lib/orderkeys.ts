// J K in a thread: the selected entry down or up among its rows, and the thread is in your order
// from then on (threadorder.ts in shared), with no days or sittings among its rows; one undo
// each. :bytime puts it back in the order things were written. A day's, week's or month's thread
// is a thread like any (docs/day-threads.md): its order is the one its lines are in.
import type { Id } from "$shared/model";
import { movedIn } from "$shared/threadorder";
import { threadHere } from "./glancekeys";
import { perform } from "./history";
import { isRow } from "./outline";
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

/** J / K in the thread on screen (at glance, the section's you're in). */
export async function moveInThread(by: 1 | -1): Promise<void> {
  const thread = threadHere();
  const r = outline.selRow;
  if (!thread || !r) return;
  if (outline.found) {
    flash("A filter shows things as written: clear it to move them", "warn");
    return;
  }
  if (r.depth !== 0 || r.context !== thread) {
    flash("[[J]] and [[K]] move the thread's own rows", "warn");
    return;
  }
  const shown = outline.rows.flatMap((x) => (isRow(x) && x.depth === 0 && x.context === thread ? [x.entry.id] : []));
  await reorder(thread, shown, r.entry.id, by);
}

/** :bytime: the thread back in the order things were written. */
export async function byTimeCommand(): Promise<void> {
  const thread = threadHere();
  if (!thread || !store.model.orders.of(thread)) {
    flash("It's in the order things were written already");
    return;
  }
  await perform("by time", [{ type: "order", data: { thread, order: [] } }]);
  flash("In the order things were written, u to undo");
}
