// Working on the plan (docs/working-on-the-plan.md, W1 to W9): what's left of a row is said, never
// only measured; rows are started and stopped, several at once, sharing the clock evenly while they
// run; and the day is a budget. Worked out from what the log says (work.ts), never stored. The
// phone has the same rules (Working.swift in day-proto), and both are held to the same cases
// (daytime.cases.json).
import type { Id } from "./events";
import type { DayRow } from "./daytime";

/** A stretch a row ran, in minutes of its day; with no end, it's still running. `share`: how many
 *  tasks were current then (W11: they share the clock, the row's among them), if said. */
export interface Stretch {
  from: number;
  to?: number;
  share?: number;
}

/** What's left of a row (minutes of work), as said at a minute of its day. */
export interface Estimate {
  left: number;
  at: number;
}

/** The day as a budget (W4, W5): the work left in it, and the day left (from now, or the day's
 *  start, to its end); and each time still ahead with more planned before it than there's time for. */
export interface Budget {
  planned: number;
  left: number;
  over: { id: Id; planned: number; until: number }[];
}

/** Running now: started, and not yet stopped (or done). */
export function isRunning(r: DayRow, now: number): boolean {
  const last = r.ran?.[r.ran.length - 1];
  if (r.done !== undefined || r.pin !== undefined || r.app !== undefined || !last) return false;
  return last.from <= now && (last.to === undefined || now < last.to);
}

/** Can be started: something to get done, with no time of its own, not a break, nor a task in
 *  parts. */
export function startable(r: DayRow, rows: readonly DayRow[]): boolean {
  return (
    r.done === undefined &&
    r.pin === undefined &&
    r.app === undefined &&
    r.partOf === undefined &&
    !rows.some((x) => x.partOf === r.id)
  );
}

/** Each minute where what's running changes, up to now (and where what's left was said). */
function cutsOf(worked: readonly DayRow[], now: number): number[] {
  const cuts = new Set([now]);
  for (const r of worked) {
    for (const s of r.ran ?? []) {
      cuts.add(Math.min(s.from, now));
      cuts.add(Math.min(s.to ?? now, now));
    }
    if (r.estimate) cuts.add(Math.min(r.estimate.at, now));
  }
  return [...cuts].sort((a, b) => a - b);
}

/** How many share the clock with a row from minute `a` (its stretch's share; at least those running). */
const sharing = (on: readonly DayRow[], a: number): number =>
  Math.max(
    on.length,
    ...on.map((r) => r.ran?.find((s) => s.from <= a && (s.to === undefined || a < s.to))?.share ?? 0),
  );

/** W3: what each row's been credited by now, since what was last said of what's left of it: while
 *  n tasks are current, each is credited 1/n of the time that passes (W11). */
export function credits(rows: readonly DayRow[], now: number): Map<Id, number> {
  const worked = rows.filter((r) => (r.ran ?? []).length > 0);
  const at = cutsOf(worked, now);
  const credit = new Map<Id, number>();
  at.slice(1).forEach((b, i) => {
    const a = at[i] ?? b;
    const on = worked.filter((r) => (r.ran ?? []).some((s) => s.from <= a && b <= Math.min(s.to ?? now, now)));
    const n = sharing(on, a);
    for (const r of on) if (a >= (r.estimate?.at ?? -Infinity)) credit.set(r.id, (credit.get(r.id) ?? 0) + (b - a) / n);
  });
  return credit;
}

/** W1: what's left of a row, in minutes: what was last said (else its length), less what it's been
 *  credited since. */
export function leftOf(r: DayRow, credit: ReadonlyMap<Id, number>): number {
  if (r.done !== undefined) return 0;
  return Math.max(0, Math.round((r.estimate?.left ?? r.length) - (credit.get(r.id) ?? 0)));
}

/** How far past what was said it's run. */
export function overOf(r: DayRow, credit: ReadonlyMap<Id, number>): number {
  if (r.done !== undefined) return 0;
  return Math.max(0, Math.round((credit.get(r.id) ?? 0) - (r.estimate?.left ?? r.length)));
}

/** W7: when each running row would end, from now: with their work left sorted, l1 to ln, the k-th
 *  ends l1 + ... + l(k-1) + (n - k + 1) x lk from now. */
export function runningEnds(order: readonly DayRow[], now: number, credit: ReadonlyMap<Id, number>): Map<Id, number> {
  const on = order.filter((r) => isRunning(r, now));
  const running = on.map((r) => ({ id: r.id, left: leftOf(r, credit) }));
  return new Map([...shared(running, sharing(on, now))].map(([id, end]) => [id, now + end]));
}

/** W7: rows sharing the clock evenly from one start, each with its work left: when each ends, from
 *  that start (their work left sorted, l1 to ln, the k-th after l1 + ... + l(k-1) + (n - k + 1) x lk;
 *  `n`, how many share it: more than the rows, when tasks off the plan are current too, W11). */
export function shared(rows: readonly { id: Id; left: number }[], n = rows.length): Map<Id, number> {
  const sorted = rows.map((r, i) => ({ ...r, i })).sort((a, b) => a.left - b.left || a.i - b.i);
  const ends = new Map<Id, number>();
  let before = 0;
  sorted.forEach(({ id, left }, k) => {
    ends.set(id, before + (Math.max(n, sorted.length) - k) * left);
    before += left;
  });
  return ends;
}

/** What a row still takes of the day: what's left of it; one with a time, the rest of its time
 *  (none once it's passed: T4). */
function taking(r: DayRow, now: number, from: number, credit: ReadonlyMap<Id, number>): number {
  if (r.done !== undefined) return 0;
  if (r.pin === undefined) return leftOf(r, credit);
  if (r.length > 0 ? r.pin + r.length <= now : r.pin < now) return 0;
  return r.pin + r.length - Math.max(r.pin, from);
}

/** W4, W5: the work left in the day against the day left; and, before each time still ahead, what's
 *  planned above it in the order against the time until it, where that's more. `order` is the
 *  order on screen (pins in time order, each with what hangs after it); `start` and `end` the
 *  day's. */
export function budgetOf(
  order: readonly DayRow[],
  rows: readonly DayRow[],
  now: number,
  day: { start: number; end: number },
): Budget {
  const credit = credits(rows, now);
  const from = Math.max(now, day.start);
  const over: Budget["over"] = [];
  let planned = 0;
  for (const r of order) {
    if (r.pin !== undefined && r.pin > from && planned > r.pin - from)
      over.push({ id: r.id, planned, until: r.pin - from });
    planned += taking(r, now, from, credit);
  }
  return { planned, left: Math.max(0, day.end - from), over };
}

/** What's done stopped when it was done. */
export function closedAt(ran: readonly Stretch[], done: number | undefined): Stretch[] {
  if (done === undefined) return [...ran];
  return ran.filter((s) => s.from < done).map((s) => ({ ...s, to: Math.min(s.to ?? done, done) }));
}
