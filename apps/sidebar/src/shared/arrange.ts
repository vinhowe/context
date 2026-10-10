// The day in order and in time, as the phone lays it out (and the sidebar's Plan follows): a
// day's plan in order (`arrange`), and where the parts of the day start (`divide`). For each day
// the latest arrange stands; plans made since that it doesn't name follow it. Where the parts
// start holds from the day it was said until another says otherwise, so a change never moves an
// earlier day: each day reads the latest said from on or before it.
import type { Envelope, Id } from "./events";
import type { Model } from "./model";

export type Division = Omit<Envelope<"divide">["data"], "from">;

/** Before anything's said: morning at 7, afternoon at 12, evening at 5, the day over at 10. */
export const DIVISION: Division = { morning: "07:00", afternoon: "12:00", evening: "17:00", end: "22:00" };

export class Arrangement {
  /** day → its plan in order, as last arranged */
  private readonly orders = new Map<string, Id[]>();
  /** from day → where the parts start from then on, as last said for that day */
  private readonly divisions = new Map<string, Division>();

  /** (Arranged as nothing: no order, as before any was said; undo says so.) */
  arrange({ data }: Envelope<"arrange">): void {
    if (data.order.length) this.orders.set(data.day, data.order);
    else this.orders.delete(data.day);
  }

  divide({ data: { from, ...division } }: Envelope<"divide">): void {
    this.divisions.set(from, division);
  }

  orderOf(day: string): readonly Id[] | undefined {
    return this.orders.get(day);
  }

  /** Where the parts start on a day: the latest said from on or before it. */
  divisionOn(day: string): Division {
    let best: string | undefined;
    for (const from of this.divisions.keys()) if (from <= day && (best === undefined || from > best)) best = from;
    return best === undefined ? DIVISION : (this.divisions.get(best) ?? DIVISION);
  }

  /** As said for exactly that day, if it was. */
  saidFor(from: string): Division | undefined {
    return this.divisions.get(from);
  }
}

export const ARRANGE_APPLY: {
  arrange: (m: Model, ev: Envelope<"arrange">) => void;
  divide: (m: Model, ev: Envelope<"divide">) => void;
} = {
  arrange: (m, ev) => {
    m.arrangement.arrange(ev);
  },
  divide: (m, ev) => {
    m.arrangement.divide(ev);
  },
};

/** A day's items in its order: those it names as named, then the rest as they came. */
export function inOrder<T extends { entry: Id }>(items: readonly T[], order: readonly Id[] | undefined): T[] {
  if (!order) return [...items];
  const at = new Map(order.map((id, i) => [id, i]));
  const named = items.filter((i) => at.has(i.entry)).sort((a, b) => (at.get(a.entry) ?? 0) - (at.get(b.entry) ?? 0));
  return [...named, ...items.filter((i) => !at.has(i.entry))];
}
