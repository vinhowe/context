// A thread in your order (the user, 2026-11-08: threads reorderable, "like all threads"). Written
// in order is how a thread reads until you move something in it (J K); then `order {thread,
// order}` says its entries' order, the latest standing whole. Entries it doesn't name (written
// since, or filed in later) follow it, in the order they were written, so what's new is still at
// the end. An empty order: back to the order they were written in.
import type { Envelope, EventData, Id } from "./events";
import type { Draft, Entry, Model } from "./model";

export class ThreadOrders {
  /** thread → its entries in order, as last said */
  private readonly orders = new Map<Id, readonly Id[]>();

  order({ data }: Envelope<"order">): void {
    if (data.order.length) this.orders.set(data.thread, data.order);
    else this.orders.delete(data.thread);
  }

  /** The thread's order, if one's been said. */
  of(thread: Id): readonly Id[] | undefined {
    return this.orders.get(thread);
  }
}

/** Entries (as written) in the thread's order: those it names as named, then the rest. */
export function inThreadOrder(m: Model, thread: Id, entries: readonly Entry[]): readonly Entry[] {
  const order = m.orders.of(thread);
  if (!order) return entries;
  const at = new Map(order.map((id, i) => [id, i]));
  const named = entries.filter((e) => at.has(e.id)).sort((a, b) => (at.get(a.id) ?? 0) - (at.get(b.id) ?? 0));
  return [...named, ...entries.filter((e) => !at.has(e.id))];
}

/** The thread's order (`all`, every entry in it, in order) with `entry` swapped with the row `by`
 *  places from it among `shown` (the rows on screen, in order: crossed-off and private ones aren't),
 *  or undefined at an end, or when it isn't shown. */
export function movedIn(all: readonly Id[], shown: readonly Id[], entry: Id, by: 1 | -1): Id[] | undefined {
  const other = shown[shown.indexOf(entry) + by];
  const i = all.indexOf(entry);
  const j = other === undefined ? -1 : all.indexOf(other);
  if (!shown.includes(entry) || other === undefined || i < 0 || j < 0) return undefined;
  const next = [...all];
  next[i] = other;
  next[j] = entry;
  return next;
}

/** The thread's order (`all`) with `entry`, new, put after `anchor` or before it (`before`; with
 *  no anchor, first), or undefined where it comes last anyway (what's written since follows an
 *  order). */
export function placedIn(all: readonly Id[], entry: Id, anchor: Id | null, before: boolean): Id[] | undefined {
  const at = anchor === null ? (before ? 0 : all.length) : all.indexOf(anchor);
  const i = before ? at : at + 1;
  if (at < 0 || i >= all.length) return undefined;
  return [...all.slice(0, i), entry, ...all.slice(i)];
}

export const ORDER_APPLY = {
  order: (m: Model, ev: Envelope<"order">): void => {
    m.orders.order(ev);
  },
};

/** What puts a thread's order back as it is now (none: the order they were written in). */
export const ORDER_UNDO = {
  order: ({ data }: { data: EventData["order"] }, { model }: { model: Model }): Draft[] => [
    { type: "order", data: { thread: data.thread, order: [...(model.orders.of(data.thread) ?? [])] } },
  ],
};
