// The day in time: each row's start and end, its status, and what it runs into, by the rules in
// docs/day-order-cases.md (O1 to O4, T1 to T6, M3) and docs/working-on-the-plan.md (W1 to W9:
// what's running, what's left, the budget; working.ts). The phone lays its day out by the same
// rules (Day.times, Day.layout in day-proto); both are held to the same cases, recorded from the
// phone (daytime.cases.json, daytime.test.ts). Times are minutes since midnight.
import type { Id } from "./events";
import {
  budgetOf,
  credits,
  isRunning,
  leftOf,
  runningEnds,
  shared,
  type Budget,
  type Estimate,
  type Stretch,
} from "./working";
import { together } from "./together";

export const MIDNIGHT = 24 * 60;

/** A stretch a row won't start before ("afternoon", "after 14:00"), and, if it has one, an end
 *  that's only a check. */
export interface Window {
  from?: number;
  to?: number;
  label: string;
}

export interface DayRow {
  id: Id;
  title: string;
  length: number;
  /** Pinned at a time. */
  pin?: number;
  window?: Window;
  /** Done, when; and whether ahead of its time (it took none of the day's). */
  done?: number;
  early?: boolean;
  /** Time for a limited app, and why, if said. */
  app?: string;
  why?: string;
  /** A part of another row's task (around a break in it). */
  partOf?: Id;
  /** Worked on (working.ts): the stretches it ran (the last, with no end, still running), and
   *  what's left of it as last said. */
  ran?: Stretch[];
  estimate?: Estimate;
  /** Planned alongside another row (its id): laid out with it (together.ts, W10). */
  with?: Id;
}

type Status = "done" | "muted" | "current" | "planned";

interface Slot {
  start?: number;
  end?: number;
  status: Status;
  /** What it runs into (M3), in words: amber, never fixed. */
  clash?: string;
}

export interface Laid {
  /** As on screen: what's done as it was done, then what's left, in time order (O3). */
  order: DayRow[];
  slots: Map<Id, Slot>;
}

/** The parts of the day: where each starts, and (the last) where the day ends. */
export interface Part {
  label: string;
  from?: number;
  to?: number;
}

/** "09:30" as minutes since midnight (past midnight, until 4am, still the day before: "25:10"). */
export function minuteOf(text: string): number | undefined {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text);
  return m ? Number(m[1]) * 60 + Number(m[2]) : undefined;
}

/** Minutes as "09:30", as the facts say a time. */
export const hhmm = (m: number): string =>
  `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** A time of day; past midnight is the next day's clock. */
export function clock(m: number): string {
  return m === MIDNIGHT ? "midnight" : `${String(Math.floor(m / 60) % 24)}:${String(m % 60).padStart(2, "0")}`;
}

export function duration(m: number): string {
  const h = Math.floor(m / 60);
  const mm = m % 60;
  if (h === 0) return `${String(mm)}m`;
  return mm > 0 ? `${String(h)}h${String(mm).padStart(2, "0")}` : `${String(h)}h`; // "3h08", not "3h8"
}

/** T3: nothing starts before the day does; the day ends when evening does (only a check). */
const dayStart = (parts: readonly Part[]) => parts[0]?.from ?? 7 * 60;
const dayEnd = (parts: readonly Part[]) => parts[parts.length - 1]?.to ?? 22 * 60;

/** O3: pinned rows in time order, each followed by the unpinned rows that hang after it. */
function displayOrder(rows: readonly DayRow[]): DayRow[] {
  const head: DayRow[] = [];
  const groups: { pin: number; at: number; rows: DayRow[] }[] = [];
  for (const r of rows) {
    if (r.pin !== undefined) groups.push({ pin: r.pin, at: groups.length, rows: [r] });
    else if (groups.length === 0) head.push(r);
    else groups[groups.length - 1]?.rows.push(r);
  }
  groups.sort((a, b) => a.pin - b.pin || a.at - b.at);
  return [...head, ...groups.flatMap((g) => g.rows)];
}

/** T2: what's done is behind now, where it was done. Ticked while under way, it ran until it was
 *  ticked; ticked ahead of its time, it's a mark at the tick. */
function doneSlots(order: readonly DayRow[], slots: Map<Id, Slot>): void {
  let doneEnd = -Infinity;
  const done = order.filter((r) => r.done !== undefined).sort((a, b) => (a.done ?? 0) - (b.done ?? 0));
  for (const r of done) {
    const d = r.done ?? 0;
    if (r.early === true || (r.pin !== undefined && d < r.pin)) {
      slots.set(r.id, { start: d, end: d, status: "planned" });
      continue;
    }
    const s = doneSlot(r, d, doneEnd);
    slots.set(r.id, { ...s, status: "planned" });
    doneEnd = Math.max(doneEnd, s.end);
  }
}

/** Where something done ran: a pin from its time; something started from when it was last
 *  started (W6: a start hours before, soon stopped, doesn't stretch it over all that's happened
 *  since); anything else for its length before it was done. */
function doneSlot(r: DayRow, d: number, doneEnd: number): { start: number; end: number } {
  if (r.pin !== undefined) return { start: r.pin, end: Math.min(d, r.pin + r.length) };
  const from = runFrom(r.ran?.filter((s) => s.from <= d) ?? []);
  return from !== undefined ? { start: from, end: d } : { start: Math.max(d - r.length, doneEnd), end: d };
}

/** Where its last run began: its last stretch, and those before it with nothing between (a stretch
 *  cut where how many share the clock changed is one run all the same). */
function runFrom(ran: readonly Stretch[]): number | undefined {
  let i = ran.length - 1;
  while (i > 0 && ran[i - 1]?.to === ran[i]?.from) i--;
  return ran[i]?.from;
}

/** O4: a row that can't start before a pin still to come below it goes after it (and the next). */
function pastPins(start: number, length: number, below: readonly DayRow[], now: number): number {
  let s = start;
  for (const next of below) {
    if (next.pin === undefined || next.pin <= now) continue;
    if (s < next.pin || (length === 0 && s === next.pin)) break; // taking no time, it fits at the pin
    s = Math.max(s, next.pin + next.length);
  }
  return s;
}

/** Each of a row and what's planned alongside it (W10), from one start: when each ends. */
function placed(slots: Map<Id, Slot>, ends: ReadonlyMap<Id, number>, start: number | undefined): void {
  for (const [id, end] of ends)
    slots.set(id, start === undefined ? { status: "planned" } : { start, end: start + end, status: "planned" });
}

interface Flow {
  slots: Map<Id, Slot>;
  left: readonly DayRow[];
  credit: ReadonlyMap<Id, number>;
  groups: ReadonlyMap<Id, DayRow[]>;
  now: number;
}

/** A row still to do (and what's planned alongside it, as long as they take together, W10): at its
 *  time (O1), or flowing from `at` around the pins below it (O4); where what follows starts. */
function placeRow(f: Flow, r: DayRow, i: number, at: number): number {
  const each = shared((f.groups.get(r.id) ?? [r]).map((x) => ({ id: x.id, left: leftOf(x, f.credit) })));
  const length = Math.max(0, ...each.values());
  if (r.pin !== undefined) {
    placed(f.slots, each, r.pin);
    return r.pin > f.now ? Math.max(at, r.pin + length) : at;
  }
  const start = pastPins(Math.max(at, r.window?.from ?? -1), length, f.left.slice(i + 1), f.now);
  placed(f.slots, each, start < MIDNIGHT ? start : undefined);
  return start + length;
}

/** T1, T3, T5, O1, O4, T6: what's left flows from now (or the day's start, or a pin under way's end)
 *  around its pins; one that can't start before midnight has no time today. W6, W7: what's running,
 *  from when it was started to when it would end, and what's left after it; each as long as what's
 *  left of it (W1). W10: what's planned alongside a row is laid out with it, not where it is in the
 *  order. */
function leftSlots(order: readonly DayRow[], rows: readonly DayRow[], now: number, parts: readonly Part[]) {
  const slots = new Map<Id, Slot>();
  const left = order.filter((r) => r.done === undefined);
  const credit = credits(rows, now);
  const ends = runningEnds(order, now, credit);
  const groups = together(rows, now);
  const alongside = new Set([...groups.values()].flatMap((g) => g.slice(1).map((r) => r.id)));
  const flow: Flow = { slots, left, credit, groups, now };
  let at = Math.max(now, dayStart(parts), ...ends.values());
  for (const r of left)
    if (r.pin !== undefined && r.pin <= now && now < r.pin + r.length) at = Math.max(at, r.pin + r.length);
  left.forEach((r, i) => {
    const end = ends.get(r.id);
    if (end !== undefined) slots.set(r.id, { start: runFrom(r.ran ?? []) ?? now, end, status: "planned" });
    else if (!alongside.has(r.id)) at = placeRow(flow, r, i, at);
  });
  return slots;
}

/** Each row's start and end, in the order on screen (O3: in time order; no time today, after). */
export function times(rows: readonly DayRow[], now: number, parts: readonly Part[]): Laid {
  const order = displayOrder(rows);
  const slots = leftSlots(order, rows, now, parts);
  doneSlots(order, slots);
  const keyed = order.map((r, i) => ({ start: slots.get(r.id)?.start ?? Infinity, i, r }));
  keyed.sort((a, b) => a.start - b.start || a.i - b.i);
  return { order: keyed.map((k) => k.r), slots };
}

/** T4: only a time can be missed. */
const missed = (r: DayRow, start: number, end: number, now: number): boolean =>
  r.pin !== undefined && (r.length > 0 ? end <= now : start < now);

/** Under way: what's running (W6); else what's left, where it flows from now (T1), unless
 *  something's been started (`started`): a time under way is, whatever's running. */
function statusOf(r: DayRow, s: Slot, now: number, started: boolean): Status {
  if (r.done !== undefined) return "done";
  if (isRunning(r, now)) return "current";
  const { start, end } = s;
  if (start === undefined || end === undefined) return "planned";
  if (missed(r, start, end, now)) return "muted";
  const flows = r.pin !== undefined || !started;
  return flows && start <= now && now < end ? "current" : "planned";
}

/** M3, W5: what a row with a time still to come runs into, in amber: a pin, the day's end. Only a
 *  time is on the clock: a flexible row's too much is the budget's to say. */
function clashOf(r: DayRow, s: Slot, next: DayRow | undefined, parts: readonly Part[]): string | undefined {
  const end = s.end;
  if (r.pin === undefined || end === undefined) return undefined;
  return intoPin(end, next) ?? pastEnd(end, dayEnd(parts));
}

function intoPin(end: number, next: DayRow | undefined): string | undefined {
  return next?.pin !== undefined && end > next.pin
    ? `runs into ${next.title} by ${duration(end - next.pin)}`
    : undefined;
}

function pastEnd(end: number, dayEnds: number): string | undefined {
  return end > dayEnds ? `past the end of the day by ${duration(end - dayEnds)}` : undefined;
}

/** Times, and each row's status and clash. */
export function laidOut(rows: readonly DayRow[], now: number, parts: readonly Part[]): Laid {
  const t = times(rows, now, parts);
  const timed = t.order.filter((r) => t.slots.get(r.id)?.start !== undefined);
  const started = rows.some((r) => isRunning(r, now));
  for (const r of t.order) {
    const was = t.slots.get(r.id);
    if (!was) continue;
    const s: Slot = { ...was, status: statusOf(r, was, now, started) };
    if (s.status === "planned" || s.status === "current") {
      const i = timed.findIndex((x) => x.id === r.id);
      const clash = clashOf(r, s, i >= 0 ? timed[i + 1] : undefined, parts);
      if (clash) s.clash = clash;
    }
    t.slots.set(r.id, s);
  }
  return t;
}

/** Where a pinned time goes in the list: right after the last row that starts before it. */
export function indexForTime(rows: readonly DayRow[], now: number, parts: readonly Part[], at: number): number {
  const t = times(rows, now, parts);
  const before = t.order.filter((r) => (t.slots.get(r.id)?.start ?? Infinity) < at);
  const last = before[before.length - 1];
  return last ? rows.findIndex((r) => r.id === last.id) + 1 : 0;
}

/** W4, W5: the day as a budget (working.ts), over the rows in the order on screen. */
export function budget(rows: readonly DayRow[], now: number, parts: readonly Part[]): Budget {
  return budgetOf(displayOrder(rows), rows, now, { start: dayStart(parts), end: dayEnd(parts) });
}
