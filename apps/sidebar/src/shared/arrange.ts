// The day in order and in time, as the phone lays it out (and the sidebar's Plan follows): a
// day's plan in order (`arrange`), and where the parts of the day start (`divide`). For each day
// the latest arrange stands; plans made since that it doesn't name follow it. Where the parts
// start holds from the day it was said until another says otherwise, so a change never moves an
// earlier day: each day reads the latest said from on or before it.
import type { Envelope, Id } from "./events";
import type { Standing } from "./livestore/standing";

export type Division = Omit<Envelope<"divide">["data"], "from">;

/** Before anything's said: morning at 7, afternoon at 12, evening at 5, the day over at 10. */
export const DIVISION: Division = { morning: "07:00", afternoon: "12:00", evening: "17:00", end: "22:00" };

const isDivision = (v: unknown): v is Division =>
  typeof v === "object" &&
  v !== null &&
  (["morning", "afternoon", "evening", "end"] as const).every(
    (k) => typeof (v as Record<string, unknown>)[k] === "string",
  );

/** A division as the table holds it, checked. */
export const divisionFrom = (v: unknown): Division | null => (isDivision(v) ? v : null);

/** Each day's order and where the parts of the day start, as they stand (livestore/standing.ts). */
export class Arrangement {
  /** day → its plan in order, as last arranged (arranged as nothing: no order, as before any) */
  private readonly orders: Standing<readonly Id[]>;
  /** from day → where the parts start from then on, as last said for that day */
  private readonly divisions: Standing<Division>;

  constructor(orders: Standing<readonly Id[]>, divisions: Standing<Division>) {
    this.orders = orders;
    this.divisions = divisions;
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

/** A day's items in its order: those it names as named, then the rest as they came. */
export function inOrder<T extends { entry: Id }>(items: readonly T[], order: readonly Id[] | undefined): T[] {
  if (!order) return [...items];
  const at = new Map(order.map((id, i) => [id, i]));
  const named = items.filter((i) => at.has(i.entry)).sort((a, b) => (at.get(a.entry) ?? 0) - (at.get(b.entry) ?? 0));
  return [...named, ...items.filter((i) => !at.has(i.entry))];
}
