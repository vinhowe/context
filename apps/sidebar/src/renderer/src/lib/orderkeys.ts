// J K on any row in a thread (at root or nested inside an open fold): the selected entry down or
// up among its visible siblings, putting its parent thread in your order from then on
// (threadorder.ts in shared), with no days or sittings among its rows; one undo each. :bytime
// puts it back in the order things were written. A day's, week's or month's thread is a thread
// like any (docs/day-threads.md): its order is the one its lines are in.
import type { Id } from "$shared/model";
import { threadHere } from "./glancekeys";
import { perform } from "./history";
import { outdent } from "./nesting";
import type { Row } from "./outline";
import { movedBlockIn, reorderThreadOf, shownSiblings } from "./reorder";
import { keepSelected, outline } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash } from "./ui.svelte";
import { view } from "./view.svelte";

/** The thread's entries, in its order. */
export const orderOf = (thread: Id): Id[] => view.seen.inOrder(thread, view.seen.members(thread)).map((e) => e.id);

const pathOf = (key: string): string => key.slice(0, key.lastIndexOf("/"));

/** `entries` down or up as one block among the thread's entries that are `shown`. Returns false at boundary. */
async function reorderBlock(thread: Id, shown: readonly Id[], entries: readonly Id[], by: 1 | -1): Promise<boolean> {
  const all = orderOf(thread);
  const next = movedBlockIn(all, shown, entries, by);
  if (!next) return false;
  await keepSelected(() => perform("move", [{ type: "order", data: { thread, order: next } }]));
  return true;
}

/** J / K: move the selected row (or VISUAL sibling block) down or up among its siblings in its
 *  parent thread (at any depth). Past the top or bottom of a nested parent fold, pops out right
 *  before (`K`) or after (`J`) that parent. VISUAL selection stays active for repeated J / K. */
export async function moveInThread(by: 1 | -1, target?: readonly Row[]): Promise<void> {
  const rows = target ?? outline.selectedRoots;
  const first = rows[0];
  if (!first) return;
  const root = threadHere();
  const thread = reorderThreadOf(first, root);
  if (!thread && !root) return;
  if (outline.found) {
    flash("A filter shows things as written: clear it to move them", "warn");
    return;
  }
  if (!thread) {
    flash("[[J]] and [[K]] move a thread's rows", "warn");
    return;
  }
  const parentPath = pathOf(first.key);
  if (!rows.every((r) => reorderThreadOf(r, root) === thread && pathOf(r.key) === parentPath)) {
    flash("Select sibling rows in the same thread to move together", "warn");
    return;
  }
  const shown = shownSiblings(outline.rows, first);
  const moved = await reorderBlock(
    thread,
    shown,
    rows.map((r) => r.entry.id),
    by,
  );
  if (!moved && first.depth > 0) {
    await outdent(rows, by < 0 ? "before" : "after");
  }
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
