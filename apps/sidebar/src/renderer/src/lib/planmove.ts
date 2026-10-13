// J and K: a row of the day's plan down or up, as the Plan shows it (in time), written as the
// day's order (arrange), as the phone's list moves a row. Where you put it is the newer word on
// when (M1, docs/day-order-cases.md): a time it had goes, and so does a part of the day it
// couldn't keep where it is now. Rows planned alongside move as one (alongside.ts).
import type { DayItem } from "$shared/plan";
import { planFor } from "$shared/plan";
import { clock, minuteOf, times, type DayRow, type Part } from "$shared/daytime";
import { dayRows } from "$shared/dayrows";
import type { Draft, Id } from "$shared/model";
import { dayInTime, inTime } from "./dayplan";
import { perform } from "./history";
import { groupsOf, leadsOf, unitsOf } from "./alongside";
import { alongside } from "./planning";
import { store } from "./store.svelte";

/** Down (1) or up (-1) one row; what it says, or nothing if it can't go further. Rows planned
 *  alongside (W10, alongside.ts) move as one, led by the first; another of them moves out, on its
 *  own again; and a row steps past a group whole. */
export async function movePlan(entry: Id, by: 1 | -1, day: string, nowMs: number): Promise<string | undefined> {
  const t = dayInTime(store.model, day, nowMs);
  const order = inTime(planFor(store.model, day), t).map((i) => i.entry);
  const groups = groupsOf(t);
  const lead = leadsOf(t).get(entry);
  if (lead) return moveOut(entry, lead.title, by, { day, order, groups });
  const units = unitsOf(order, groups);
  const i = units.findIndex((u) => u[0] === entry);
  const other = units[i + by];
  if (i < 0 || other === undefined) return undefined;
  const next = units.flatMap((u, k) => (k === i ? other : k === i + by ? (units[i] ?? []) : u));
  const { said, drafts } = cleared(entry, day, next, t.now);
  await perform("move", [{ type: "arrange", data: { day, order: next } }, ...drafts]);
  return said;
}

/** J or K on a row planned alongside another: out of the group, after it or before it. */
async function moveOut(
  entry: Id,
  lead: string,
  by: 1 | -1,
  { day, order, groups }: { day: string; order: readonly Id[]; groups: ReturnType<typeof groupsOf> },
): Promise<string> {
  const was = unitsOf(order, groups);
  const g = was.findIndex((u) => u.includes(entry));
  const units = was.map((u) => u.filter((id) => id !== entry));
  units.splice(by > 0 ? g + 1 : g, 0, [entry]);
  await alongside([entry], null, day, units.flat());
  return `On its own, ${by > 0 ? "after" : "before"} ${lead}`;
}

function cleared(entry: Id, day: string, order: readonly Id[], now: number): { said: string; drafts: Draft[] } {
  const item = store.model.plans.item(day, entry);
  // A break is no plan's row to commit again; one started stays where it ran.
  if (item?.choice !== "in" || store.model.plans.breaks.get(entry)) return { said: "Moved", drafts: [] };
  if (item.at) return { said: `No longer at ${clock(minuteOf(item.at) ?? 0)}`, drafts: [without(item, day, "at")] };
  if (item.part && !partKept(rowsIn(day, order, now), entry, now)) {
    return { said: `No longer ${item.part}`, drafts: [without(item, day, "part")] };
  }
  return { said: "Moved", drafts: [] };
}

/** The item planned again as it is, but for its time or its part of the day. */
function without(item: DayItem, day: string, gone: "at" | "part"): Draft {
  const { entry, limit, at, aim, part, app, into } = item;
  return {
    type: "commit",
    data: {
      entry,
      day,
      ...(limit === undefined ? {} : { limit }),
      ...(at && gone !== "at" ? { at } : {}),
      ...(aim ? { aim } : {}),
      ...(part && gone !== "part" ? { part } : {}),
      ...(app ? { app } : {}),
      ...(into === undefined ? {} : { into }),
    },
  };
}

/** The day's rows with its tasks in `order` (a task in parts keeps them together). */
function rowsIn(day: string, order: readonly Id[], now: number): { rows: DayRow[]; parts: Part[] } {
  const { rows, parts } = dayRows(store.model, day, now);
  const at = new Map(order.map((id, k) => [id, k]));
  const rank = (r: DayRow) => at.get(r.partOf ?? r.id) ?? order.length;
  return {
    rows: rows
      .map((r, k) => ({ r, k }))
      .sort((a, b) => rank(a.r) - rank(b.r) || a.k - b.k)
      .map((x) => x.r),
    parts,
  };
}

/** Whether a row keeps its part of the day where it is: it ends within it, and wouldn't have to
 *  wait for it to start (the phone's windowBroken and waitsForWindow). */
function partKept({ rows, parts }: { rows: DayRow[]; parts: Part[] }, id: Id, now: number): boolean {
  const w = rows.find((r) => r.id === id)?.window;
  if (!w) return true;
  const s = times(rows, now, parts).slots.get(id);
  if (s?.end === undefined || (w.to !== undefined && s.end > w.to)) return false;
  const free = rows.map((r) =>
    r.id === id ? { ...r, window: { label: w.label, ...(w.to === undefined ? {} : { to: w.to }) } } : r,
  );
  const start = times(free, now, parts).slots.get(id)?.start;
  return !(start !== undefined && w.from !== undefined && start < w.from);
}
