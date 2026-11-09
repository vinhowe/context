// J K in a thread: the selected entry down or up among its rows, and the thread is in your order
// from then on (threadorder.ts in shared), with no days or sittings among its rows; one undo
// each. :bytime puts it back in the order things were written. At Today, the same on the week's
// and the month's rows: within their buffer (buffers.ts).
import type { Id } from "$shared/model";
import { bufferOf, isQueued } from "$shared/buffers";
import { movedIn } from "$shared/threadorder";
import { perform } from "./history";
import { isRow, type Row } from "./outline";
import { keepSelected, outline } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash } from "./ui.svelte";
import { view } from "./view.svelte";
import { keyDay } from "./withkeys";

/** `entry` down or up among the thread's entries that are `shown`. */
async function reorder(thread: Id, shown: readonly Id[], entry: Id, by: 1 | -1): Promise<void> {
  const all = view.seen.inOrder(thread, store.model.members(thread)).map((e) => e.id);
  const next = movedIn(all, shown, entry, by);
  if (!next) return;
  await keepSelected(() => perform("move", [{ type: "order", data: { thread, order: next } }]));
}

/** J / K in the thread on screen. */
export async function moveInThread(by: 1 | -1): Promise<void> {
  const thread = view.current?.id;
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

/** A row's at Today on the week or the month: which. */
export const queueOf = (r: Row | undefined): "week" | "month" | undefined =>
  r?.depth === 0 && (r.section === "week" || r.section === "month") ? r.section : undefined;

/** J / K on a row of the week or the month at Today: within its buffer. */
export async function moveInBuffer(span: "week" | "month", by: 1 | -1): Promise<void> {
  const day = keyDay();
  const buffer = bufferOf(store.model, span, day);
  const r = outline.selRow;
  const queued = (id: Id): boolean => isQueued(store.model, id, span, day);
  if (!buffer || !r || !queued(r.entry.id)) {
    flash(`[[J]] and [[K]] move what's in the ${span}'s buffer, not the phone's aims`, "warn");
    return;
  }
  const shown = outline.rows.flatMap((x) =>
    isRow(x) && x.depth === 0 && x.section === span && queued(x.entry.id) ? [x.entry.id] : [],
  );
  await reorder(buffer.id, shown, r.entry.id, by);
}

/** :bytime: the thread back in the order things were written. */
export async function byTimeCommand(): Promise<void> {
  const thread = view.current?.id;
  if (!thread || !store.model.orders.of(thread)) {
    flash("It's in the order things were written already");
    return;
  }
  await perform("by time", [{ type: "order", data: { thread, order: [] } }]);
  flash("In the order things were written, u to undo");
}
