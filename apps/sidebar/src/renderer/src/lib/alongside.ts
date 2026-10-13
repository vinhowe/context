// Rows planned alongside another (W10, docs/working-on-the-plan.md; $shared/together.ts): in the
// Plan, each shows indented under the row it's with, "with Blog" in its details and no time of its
// own; it's laid out with that row, sharing the clock (W7). Here: the groups as the day is laid
// out, and the day's order with a group kept together or a row taken out of one.
import type { DayRow } from "$shared/daytime";
import type { Id } from "$shared/model";
import { together } from "$shared/together";
import type { DayInTime } from "./dayplan";

/** Each lead's group (it first), from the day as it's laid out. */
export const groupsOf = (t: DayInTime): Map<Id, DayRow[]> => together(t.laid.order, t.now);

/** The row each grouped row is with (its group's lead). */
export function leadsOf(t: DayInTime): Map<Id, DayRow> {
  const out = new Map<Id, DayRow>();
  for (const [, [lead, ...rest]] of groupsOf(t)) if (lead) for (const r of rest) out.set(r.id, lead);
  return out;
}

/** The day's order as units: a lead and the rows with it, or a row on its own. */
export function unitsOf(order: readonly Id[], groups: ReadonlyMap<Id, readonly DayRow[]>): Id[][] {
  const inGroup = new Map<Id, Id>();
  for (const [lead, rows] of groups) for (const r of rows) inGroup.set(r.id, lead);
  const out: Id[][] = [];
  for (const id of order) {
    const lead = inGroup.get(id);
    if (lead === undefined) out.push([id]);
    else if (lead === id) out.push((groups.get(lead) ?? []).map((r) => r.id));
  }
  return out;
}

/** `entries` put right after `lead` and the rows already with it, in the order given. */
export function orderAfter(
  order: readonly Id[],
  entries: readonly Id[],
  lead: Id,
  groups: ReadonlyMap<Id, readonly DayRow[]>,
): Id[] {
  const moving = new Set(entries);
  const rest = order.filter((id) => !moving.has(id));
  const members = new Set((groups.get(lead) ?? []).map((r) => r.id).filter((id) => !moving.has(id)));
  members.add(lead);
  const last = rest.reduce((at, id, i) => (members.has(id) ? i : at), -1);
  return last < 0 ? [...rest, ...entries] : [...rest.slice(0, last + 1), ...entries, ...rest.slice(last + 1)];
}
