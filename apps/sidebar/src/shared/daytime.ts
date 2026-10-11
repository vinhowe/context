// The day in time: each row's start and end, its status, and what it runs into, by the rules in
// docs/day-order-cases.md (O1 to O4, T1 to T6, M3). The phone lays its day out by the same rules
// (Day.times, Day.layout in day-proto); both are held to the same cases, recorded from the phone
// (daytime.cases.json, daytime.test.ts). Times are minutes since midnight.
import type { Id } from "./events";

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
}

type Status = "done" | "muted" | "current" | "planned";

export interface Slot {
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

/** A time of day; past midnight is the next day's clock. */
export function clock(m: number): string {
  return m === MIDNIGHT ? "midnight" : `${String(Math.floor(m / 60) % 24)}:${String(m % 60).padStart(2, "0")}`;
}

export function duration(m: number): string {
  const h = Math.floor(m / 60);
  const mm = m % 60;
  if (h === 0) return `${String(mm)}m`;
  return mm > 0 ? `${String(h)}h${String(mm)}` : `${String(h)}h`;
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
    const s =
      r.pin !== undefined
        ? { start: r.pin, end: Math.min(d, r.pin + r.length) }
        : { start: Math.max(d - r.length, doneEnd), end: d };
    slots.set(r.id, { ...s, status: "planned" });
    doneEnd = Math.max(doneEnd, s.end);
  }
}

/** O4: a row that can't start before a pin still to come below it goes after it (and the next). */
function pastPins(start: number, r: DayRow, below: readonly DayRow[], now: number): number {
  let s = start;
  for (const next of below) {
    if (next.pin === undefined || next.pin <= now) continue;
    if (s < next.pin || (r.length === 0 && s === next.pin)) break; // taking no time, it fits at the pin
    s = Math.max(s, next.pin + next.length);
  }
  return s;
}

/** T1, T3, T5, O1, O4, T6: what's left flows from now (or the day's start, or a pin under way's end)
 *  around its pins; one that can't start before midnight has no time today. */
function leftSlots(order: readonly DayRow[], now: number, parts: readonly Part[], slots: Map<Id, Slot>): void {
  const left = order.filter((r) => r.done === undefined);
  let at = Math.max(now, dayStart(parts));
  for (const r of left)
    if (r.pin !== undefined && r.pin <= now && now < r.pin + r.length) at = Math.max(at, r.pin + r.length);
  left.forEach((r, i) => {
    if (r.pin !== undefined) {
      slots.set(r.id, { start: r.pin, end: r.pin + r.length, status: "planned" });
      if (r.pin > now) at = Math.max(at, r.pin + r.length);
      return;
    }
    const start = pastPins(Math.max(at, r.window?.from ?? -1), r, left.slice(i + 1), now);
    slots.set(r.id, start < MIDNIGHT ? { start, end: start + r.length, status: "planned" } : { status: "planned" });
    at = start + r.length;
  });
}

/** Each row's start and end, in the order on screen (O3: in time order; no time today, after). */
export function times(rows: readonly DayRow[], now: number, parts: readonly Part[]): Laid {
  const order = displayOrder(rows);
  const slots = new Map<Id, Slot>();
  doneSlots(order, slots);
  leftSlots(order, now, parts, slots);
  const keyed = order.map((r, i) => ({ start: slots.get(r.id)?.start ?? Infinity, i, r }));
  keyed.sort((a, b) => a.start - b.start || a.i - b.i);
  return { order: keyed.map((k) => k.r), slots };
}

function statusOf(r: DayRow, s: Slot, now: number): Status {
  if (r.done !== undefined) return "done";
  const { start, end } = s;
  if (start === undefined || end === undefined) return "planned";
  // T4: only a time can be missed.
  if (r.pin !== undefined && (r.length > 0 ? end <= now : start < now)) return "muted";
  return start <= now && now < end ? "current" : "planned";
}

/** M3: what a row still to come runs into, in amber: a pin, the end of its window, the day's end. */
function clashOf(r: DayRow, s: Slot, next: DayRow | undefined, parts: readonly Part[]): string | undefined {
  const end = s.end;
  if (end === undefined) return s.status === "planned" && s.start === undefined ? "doesn't fit today" : undefined;
  return intoPin(end, next) ?? pastWindow(end, r.window) ?? pastEnd(end, dayEnd(parts));
}

function intoPin(end: number, next: DayRow | undefined): string | undefined {
  return next?.pin !== undefined && end > next.pin
    ? `runs into ${next.title} by ${duration(end - next.pin)}`
    : undefined;
}

function pastWindow(end: number, w: Window | undefined): string | undefined {
  return w?.to !== undefined && end > w.to ? `past the ${w.label} by ${duration(end - w.to)}` : undefined;
}

function pastEnd(end: number, dayEnds: number): string | undefined {
  return end > dayEnds ? `past the end of the day by ${duration(end - dayEnds)}` : undefined;
}

/** Times, and each row's status and clash. */
export function laidOut(rows: readonly DayRow[], now: number, parts: readonly Part[]): Laid {
  const t = times(rows, now, parts);
  const timed = t.order.filter((r) => t.slots.get(r.id)?.start !== undefined);
  for (const r of t.order) {
    const was = t.slots.get(r.id);
    if (!was) continue;
    const s: Slot = { ...was, status: statusOf(r, was, now) };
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
