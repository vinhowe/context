// Planning, as the log has it: what's on each day's plan, how it went, and what's waiting for a
// later day. The facts are commit/decline/uncommit/mark/schedule (events.ts); per entry and day
// the latest choice and the latest outcome stand. The Today view's sections are queries over
// this and take the day explicitly, so they're plain functions of the log and the clock.
//
// Each entry shows in at most one place in Today: on the plan (or declined), else offered from
// yesterday (yesterday.ts), else suggested because the day it was put off until has come.
import type { DayOutcome, EventData, Id } from "./events";
import type { Entry, Model } from "./model";

/** A day starts at 4am: late nights belong to the day they began. */
const DAY_STARTS_AT = 4;

export interface DayItem {
  entry: Id;
  choice: "in" | "out";
  /** Minutes: a bounded bet. */
  limit?: number;
  /** "HH:MM" */
  at?: string;
  /** The entry saying what done means that day. */
  aim?: Id;
  /** The part of the day it's for. */
  part?: string;
  /** The item it's planned alongside (together.ts, W10). */
  with?: Id;
  /** Done: when ("HH:MM", if said), whether ahead of its time, and when that was said. */
  doneAt?: string;
  early?: boolean;
  markedAt?: string;
  outcome?: DayOutcome;
  /** When it was first chosen that day: a plan keeps the order it was made in. */
  since: string;
}

const commitDetails = (d: EventData["commit"]): Partial<DayItem> => ({
  ...(d.limit !== undefined ? { limit: d.limit } : {}),
  ...(d.at !== undefined ? { at: d.at } : {}),
  ...(d.aim !== undefined ? { aim: d.aim } : {}),
  ...(d.part !== undefined ? { part: d.part } : {}),
  ...(d.with !== undefined ? { with: d.with } : {}),
});

const keptOutcome = (prev: DayItem | undefined): Partial<DayItem> => ({
  ...(prev?.outcome !== undefined ? { outcome: prev.outcome } : {}),
  ...(prev?.doneAt !== undefined ? { doneAt: prev.doneAt } : {}),
  ...(prev?.early !== undefined ? { early: prev.early } : {}),
  ...(prev?.markedAt !== undefined ? { markedAt: prev.markedAt } : {}),
});

/** The plans as the log has them, plus what's put off until a day (`schedule`). */
export class Plans {
  private readonly _days = new Map<string, Map<Id, DayItem>>();
  private readonly byEntry = new Map<Id, Map<string, DayItem>>();
  private readonly outcomes = new Map<Id, Map<string, DayOutcome>>();
  private readonly _waiting = new Map<Id, string>();

  private putItem(day: string, item: DayItem): void {
    let forDay = this._days.get(day);
    if (!forDay) {
      forDay = new Map<Id, DayItem>();
      this._days.set(day, forDay);
    }
    forDay.set(item.entry, item);
    let forEntry = this.byEntry.get(item.entry);
    if (!forEntry) {
      forEntry = new Map<string, DayItem>();
      this.byEntry.set(item.entry, forEntry);
    }
    forEntry.set(day, item);
  }

  commit(d: EventData["commit"], at: string): void {
    const prev = this._days.get(d.day)?.get(d.entry);
    this.putItem(d.day, {
      entry: d.entry,
      choice: "in",
      since: prev?.since ?? at,
      ...keptOutcome(prev),
      ...commitDetails(d),
    });
  }

  decline(d: EventData["decline"], at: string): void {
    const prev = this._days.get(d.day)?.get(d.entry);
    this.putItem(d.day, { entry: d.entry, choice: "out", since: prev?.since ?? at, ...keptOutcome(prev) });
  }

  uncommit(d: EventData["uncommit"]): void {
    const forDay = this._days.get(d.day);
    if (forDay) {
      forDay.delete(d.entry);
      if (forDay.size === 0) this._days.delete(d.day);
    }
    const forEntry = this.byEntry.get(d.entry);
    if (forEntry) {
      forEntry.delete(d.day);
      if (forEntry.size === 0) this.byEntry.delete(d.entry);
    }
  }

  mark(d: EventData["mark"], at: string): void {
    if (d.outcome) {
      let byDay = this.outcomes.get(d.entry);
      if (!byDay) {
        byDay = new Map<string, DayOutcome>();
        this.outcomes.set(d.entry, byDay);
      }
      byDay.set(d.day, d.outcome);
    } else {
      const byDay = this.outcomes.get(d.entry);
      if (byDay) {
        byDay.delete(d.day);
        if (byDay.size === 0) this.outcomes.delete(d.entry);
      }
    }
    const item = this._days.get(d.day)?.get(d.entry);
    if (!item) return;
    if (d.outcome === null) {
      delete item.outcome;
      delete item.doneAt;
      delete item.early;
      delete item.markedAt;
      return;
    }
    item.outcome = d.outcome;
    item.markedAt = at;
    if (d.at !== undefined) item.doneAt = d.at;
    else delete item.doneAt;
    if (d.early !== undefined) item.early = d.early;
    else delete item.early;
  }

  schedule(entry: Id, opens: string | null): void {
    if (opens === null) this._waiting.delete(entry);
    else this._waiting.set(entry, opens);
  }

  /** day → entry → choice and outcome */
  get days(): ReadonlyMap<string, ReadonlyMap<Id, DayItem>> {
    return this._days;
  }

  /** Entries put off until a day (`opens`). */
  get waiting(): ReadonlyMap<Id, string> {
    return this._waiting;
  }

  /** How it went on that day, if said. */
  outcomeOn(day: string, entry: Id): DayOutcome | undefined {
    return this.outcomes.get(entry)?.get(day);
  }

  /** Every day it was marked done on (whether it's still on that day: daythreads.ts doneDays). */
  markedDone(entry: Id): string[] {
    return [...(this.outcomes.get(entry) ?? [])].filter(([, o]) => o === "done").map(([d]) => d);
  }

  /** An entry's choice for a day. */
  item(day: string, entry: Id): DayItem | undefined {
    return this._days.get(day)?.get(entry);
  }

  /** Every day an entry has a choice on (in or out), and the choice, in no particular order. */
  daysOf(entry: Id): ReadonlyMap<string, DayItem> {
    return this.byEntry.get(entry) ?? new Map<string, DayItem>();
  }
}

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

/** Is this a break's entry from an earlier log (time for an app)? It stood for time in the plan, not
 *  something written: it isn't in the day's log, nor Unsorted. */
