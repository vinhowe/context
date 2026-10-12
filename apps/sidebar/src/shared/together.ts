// W10, rows planned alongside (docs/working-on-the-plan.md; the phone's Together.swift): a row said
// to be with another is laid out with it, as if they were started together where that one starts,
// each ending by W7 over their lengths: Blog 2h with Read 1h is two hours of both, then one of Blog
// alone. Started, they're what's running (W3). Only the one they're with has a time or a part of
// the day.
import type { Id } from "./events";
import type { DayRow } from "./daytime";
import { isRunning } from "./working";

/** The row a row is planned alongside, followed as far as it goes (undefined: a loop). */
export function leadOf(r: DayRow, byId: ReadonlyMap<Id, DayRow>): DayRow | undefined {
  let at = r;
  const seen = new Set([r.id]);
  for (let next = at.with === undefined ? undefined : byId.get(at.with); next;) {
    if (seen.has(next.id)) return undefined;
    seen.add(next.id);
    at = next;
    next = at.with === undefined ? undefined : byId.get(at.with);
  }
  return at;
}

/** The rows planned alongside each one, it first, in the day's order: only rows still to do and not
 *  running, with it (said to be, or with one that is), none with a time of its own. */
export function together(rows: readonly DayRow[], now: number): Map<Id, DayRow[]> {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const open = (r: DayRow): boolean => r.done === undefined && !isRunning(r, now);
  const out = new Map<Id, DayRow[]>();
  for (const r of rows) {
    if (!open(r) || r.pin !== undefined || r.with === undefined) continue;
    const lead = leadOf(r, byId);
    if (!lead || lead.id === r.id || !open(lead)) continue;
    const group = out.get(lead.id) ?? [lead];
    group.push(r);
    out.set(lead.id, group);
  }
  return out;
}
