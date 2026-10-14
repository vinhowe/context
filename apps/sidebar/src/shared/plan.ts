// Planning, as the log has it: what's on each day's plan, how it went, and what's waiting for a
// later day. The facts are commit/decline/uncommit/mark/schedule (events.ts); per entry and day
// the latest choice and the latest outcome stand. The Today view's sections are queries over
// this and take the day explicitly, so they're plain functions of the log and the clock.
//
// Each entry shows in at most one place in Today: on the plan (or declined), else carried over
// from an unsettled commitment, else suggested because the day it was put off until has come.
import type { DayOutcome, Envelope, EventType, Id } from "./events";
import { inOrder } from "./arrange";
import { Breaks, BREAK_APPLY } from "./breaks";
import type { Entry, Model } from "./model";

/** A day starts at 4am: late nights belong to the day they began. */
const DAY_STARTS_AT = 4;
/** Unsettled commitments this many days back still ask to be settled; older ones lapse. */
const CARRY_DAYS = 7;

export interface DayItem {
  entry: Id;
  choice: "in" | "out";
  /** Minutes: a bounded bet. */
  limit?: number;
  /** "HH:MM" */
  at?: string;
  /** The entry saying what done means that day. */
  aim?: Id;
  /** The part of the day it's for, and (time for an app) which app. */
  part?: string;
  app?: string;
  /** Minutes into the item before it (a break in a task), and a break's why (breaks.ts). */
  into?: number;
  why?: string;
  /** The item it's planned alongside (together.ts, W10). */
  with?: Id;
  /** Taken on as a habit (habits.ts): kept rather than done. */
  habit?: boolean;
  /** Done: when ("HH:MM", if said), whether ahead of its time, and when that was said. */
  doneAt?: string;
  early?: boolean;
  markedAt?: string;
  outcome?: DayOutcome;
  /** When it was first chosen that day: a plan keeps the order it was made in. */
  since: string;
}

export class Plans {
  /** day → entry → choice and outcome */
  readonly days = new Map<string, Map<Id, DayItem>>();
  /** Entries put off until a day (`opens`). */
  readonly waiting = new Map<Id, string>();
  /** entry → the days it has a choice on: `days` the other way round, kept in step with it. */
  private readonly byEntry = new Map<Id, Map<string, DayItem>>();
  /** Time for an app, each a fact of its own (breaks.ts). */
  readonly breaks = new Breaks();

  /** An entry's choice for a day, or a break on it. */
  item(day: string, entry: Id): DayItem | undefined {
    return this.days.get(day)?.get(entry) ?? this.breaks.item(day, entry);
  }

  /** Every day an entry has a choice on (in or out), and the choice, in no particular order. */
  daysOf(entry: Id): ReadonlyMap<string, DayItem> {
    return this.byEntry.get(entry) ?? new Map<string, DayItem>();
  }

  private choose(day: string, entry: Id, at: string): DayItem {
    let items = this.days.get(day);
    if (!items) this.days.set(day, (items = new Map<Id, DayItem>()));
    let item = items.get(entry);
    if (!item) {
      items.set(entry, (item = { entry, choice: "in", since: at }));
      let days = this.byEntry.get(entry);
      if (!days) this.byEntry.set(entry, (days = new Map<string, DayItem>()));
      days.set(day, item);
    }
    return item;
  }

  commit({ at, data }: Envelope<"commit">): void {
    const item = this.choose(data.day, data.entry, at);
    item.choice = "in";
    item.limit = data.limit;
    item.at = data.at;
    item.aim = data.aim;
    item.part = data.part;
    item.app = data.app;
    item.into = data.into;
    item.with = data.with;
    item.habit = data.habit;
  }

  decline({ at, data }: Envelope<"decline">): void {
    const item = this.choose(data.day, data.entry, at);
    item.choice = "out";
    item.limit = item.at = item.aim = item.part = item.app = item.into = item.with = item.habit = undefined;
  }

  uncommit({ data }: Envelope<"uncommit">): void {
    const items = this.days.get(data.day);
    items?.delete(data.entry);
    if (items?.size === 0) this.days.delete(data.day);
    const days = this.byEntry.get(data.entry);
    days?.delete(data.day);
    if (days?.size === 0) this.byEntry.delete(data.entry);
  }

  mark({ at, data }: Envelope<"mark">): void {
    const item = this.item(data.day, data.entry);
    if (!item) return;
    item.outcome = data.outcome ?? undefined;
    item.doneAt = item.outcome ? data.at : undefined;
    item.early = item.outcome ? data.early : undefined;
    item.markedAt = item.outcome ? at : undefined;
  }

  schedule({ data }: Envelope<"schedule">): void {
    if (data.opens === null) this.waiting.delete(data.entry);
    else this.waiting.set(data.entry, data.opens);
  }
}

type PlanEvent = Extract<EventType, "commit" | "decline" | "uncommit" | "mark" | "schedule" | "break" | "unbreak">;

/** The model's appliers for planning (choices only for entries the model knows). */
export const PLAN_APPLY: { [K in PlanEvent]: (m: Model, ev: Envelope<K>) => void } = {
  commit: (m, ev) => {
    if (m.entries.has(ev.data.entry)) m.plans.commit(ev);
  },
  decline: (m, ev) => {
    if (m.entries.has(ev.data.entry)) m.plans.decline(ev);
  },
  uncommit: (m, ev) => {
    m.plans.uncommit(ev);
  },
  mark: (m, ev) => {
    m.plans.mark(ev);
  },
  schedule: (m, ev) => {
    if (m.entries.has(ev.data.entry)) m.plans.schedule(ev);
  },
  ...BREAK_APPLY,
};

// ---- days: local dates, "2026-10-03"

const pad = (n: number) => String(n).padStart(2, "0");
const dateOf = (d: Date) => `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** The day a moment belongs to. */
export function dayOf(t: number | Date): string {
  const d = new Date(typeof t === "number" ? t : t.getTime());
  d.setHours(d.getHours() - DAY_STARTS_AT);
  return dateOf(d);
}

/** When a day starts, local time. */
export function dayStart(day: string): Date {
  const [y = 1970, m = 1, d = 1] = day.split("-").map(Number);
  return new Date(y, m - 1, d, DAY_STARTS_AT);
}

export function addDays(day: string, n: number): string {
  const d = dayStart(day);
  d.setDate(d.getDate() + n);
  return dateOf(d);
}

// ---- what Today shows

const visible = (e: Entry | undefined): e is Entry => !!e && !e.deleted;
/** Still asking for attention: not deleted, not resolved. */
const pending = (e: Entry | undefined): e is Entry => visible(e) && e.state !== "resolved";
const bySince = (a: DayItem, b: DayItem) => (a.since < b.since ? -1 : a.since > b.since ? 1 : 0);

/** A day's plan, its breaks among it, as it was arranged (arrange.ts), else in the order it was
 *  made. Habits taken on aren't in it: they're kept, not done, and have no place in the day's
 *  order (habits.ts). */
export function planFor(m: Model, day: string): DayItem[] {
  const plan = [...(m.plans.days.get(day)?.values() ?? [])]
    .filter((item) => item.choice === "in" && !item.habit && visible(m.get(item.entry)))
    .concat(m.plans.breaks.on(day))
    .sort(bySince);
  return inOrder(plan, m.arrangement.orderOf(day));
}

export interface Carried extends DayItem {
  /** The day it was committed to. */
  day: string;
}

/** Commitments from the past week that never got an outcome, newest first; each asks to be
 *  settled (done, moved or dropped). Only an entry's latest commitment counts, and not if it's
 *  chosen for today, finished, or has been put off past that day. */
export function carryOver(m: Model, today: string): Carried[] {
  const latest: Carried[] = [];
  const seen = new Set(m.plans.days.get(today)?.keys());
  for (let back = 1; back <= CARRY_DAYS; back++) {
    const day = addDays(today, -back);
    for (const item of m.plans.days.get(day)?.values() ?? []) {
      // A habit's day never carries over: what's kept is settled on its day. Nor does a break (one from
      // an earlier log, committed with an app): it was only ever asked for, that day.
      if (item.choice !== "in" || item.habit || item.app !== undefined || seen.has(item.entry)) continue;
      seen.add(item.entry);
      latest.push({ ...item, day });
    }
  }
  return latest.filter((c) => unsettled(m, c));
}

function unsettled(m: Model, { entry, day, outcome }: Carried): boolean {
  const opens = m.plans.waiting.get(entry);
  return !outcome && pending(m.get(entry)) && !(opens && opens > day);
}

export interface Suggestion {
  entry: Id;
  /** Why it's here: the day it was put off until. */
  opens: string;
}

/** Things put off until today or earlier, not chosen for any day since, nor for today. */
export function suggestions(m: Model, today: string): Suggestion[] {
  const committedSince = (entry: Id, opens: string) =>
    [...m.plans.daysOf(entry)].some(([day, item]) => day >= opens && day < today && item.choice === "in");
  return [...m.plans.waiting]
    .filter(([entry, opens]) => opens <= today && !m.plans.item(today, entry) && pending(m.get(entry)))
    .filter(([entry, opens]) => !committedSince(entry, opens))
    .map(([entry, opens]) => ({ entry, opens }))
    .sort((a, b) => (a.opens < b.opens ? -1 : a.opens > b.opens ? 1 : 0));
}

/** The day an entry is put off until, if that's still to come. */
export function waitingUntil(m: Model, entry: Id, today: string): string | undefined {
  const opens = m.plans.waiting.get(entry);
  return opens && opens > today ? opens : undefined;
}

/** Is this a break (time for an app), or a break's entry from an earlier log? It stands for time in
 *  the plan, not something written: it isn't in the day's log, nor Unsorted. */
export const isBreak = (m: Model, entry: Id): boolean =>
  !!m.plans.breaks.get(entry) || [...m.plans.daysOf(entry).values()].some((i) => !!i.app);
