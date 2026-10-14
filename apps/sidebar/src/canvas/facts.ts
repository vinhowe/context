// What the Canvas sync writes: a `canvas` fact for each item Canvas says something new of, and
// nothing else, ever (the hub refuses anything else from it). An item read for the first time, or
// changed (its due date, title, whether it's submitted), is said again in full; an item the log
// knows was due within the days read, and Canvas no longer has, is said to be gone. Each fact's id
// is fixed by the item and how many times it's been spoken of, so two syncs at once write it once.
import { createHash } from "node:crypto";
import type { CanvasItem } from "../shared/canvas";
import type { Model } from "../shared/model";
import { dayOf } from "../shared/plan";
import type { Stamped } from "../gateway/go";

/** Two sayings of an item that say the same. */
const same = (a: CanvasItem, b: CanvasItem): boolean => JSON.stringify(a) === JSON.stringify(b);

const idOf = (m: Model, item: string): string =>
  `canvas-${createHash("sha256")
    .update(`${item}#${String(m.canvas.timesSaid(item))}`)
    .digest("hex")
    .slice(0, 40)}`;

const said = (m: Model, data: CanvasItem): Stamped => ({ id: idOf(m, data.item), draft: { type: "canvas", data } });

/** The facts for what Canvas says now (`read`, due from `from` to `to`, days) that the log
 *  doesn't have yet. */
export function factsFor(m: Model, read: readonly CanvasItem[], { from, to }: { from: string; to: string }): Stamped[] {
  const now = new Set(read.map((i) => i.item));
  const changed = read.filter((i) => {
    const known = m.canvas.items.get(i.item);
    return !known || !same(known, i);
  });
  const gone = [...m.canvas.items.values()].filter((i) => {
    const day = i.due ? dayOf(Date.parse(i.due)) : undefined;
    return !i.gone && !now.has(i.item) && day !== undefined && day >= from && day <= to;
  });
  return [...changed.map((i) => said(m, i)), ...gone.map((i) => said(m, { ...i, gone: true }))];
}
