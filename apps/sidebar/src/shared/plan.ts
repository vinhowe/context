// Planning, as the log has it: what's on each day's plan, how it went, and what's waiting for a
// later day. The facts are commit/decline/uncommit/mark/schedule (events.ts); per entry and day
// the latest choice and the latest outcome stand. The Today view's sections are queries over
// this and take the day explicitly, so they're plain functions of the log and the clock.
//
// Each entry shows in at most one place in Today: on the plan (or declined), else offered from
// yesterday (yesterday.ts), else suggested because the day it was put off until has come.
import type { DayOutcome, Id } from "./events";
import { inOrder } from "./arrange";
import type { Entry, Model } from "./model";
import type { Standing } from "./livestore/standing";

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

type Row = Record<string, unknown>;
const OUTCOMES = new Set<unknown>(["done", "skipped", "slipped"]);
const isRow = (v: unknown): v is Row => typeof v === "object" && v !== null;
const text = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** What a day's item has only sometimes, from its row. */
const details = (r: Row): Partial<DayItem> => ({
  ...(typeof r.limitMin === "number" ? { limit: r.limitMin } : {}),
  ...(text(r.at) ? { at: text(r.at) } : {}),
  ...(text(r.aim) ? { aim: text(r.aim) } : {}),
  ...(text(r.part) ? { part: text(r.part) } : {}),
  ...(text(r.alongside) ? { with: text(r.alongside) } : {}),
  ...(OUTCOMES.has(r.outcome) ? { outcome: r.outcome as DayOutcome } : {}),
  ...(text(r.doneAt) ? { doneAt: text(r.doneAt) } : {}),
  ...(typeof r.early === "number" ? { early: r.early === 1 } : {}),
  ...(text(r.markedAt) ? { markedAt: text(r.markedAt) } : {}),
});

/** A day's item from its row (livestore/planned.ts), checked. */
function itemFrom(r: unknown): (DayItem & { day: string }) | null {
  if (!isRow(r) || typeof r.day !== "string" || typeof r.entry !== "string" || typeof r.since !== "string") return null;
  return { day: r.day, entry: r.entry, choice: r.choice === "out" ? "out" : "in", since: r.since, ...details(r) };
}

interface Kept {
  /** day → entry → choice and outcome */
  days: Map<string, Map<Id, DayItem>>;
  /** entry → the days it has a choice on: `days` the other way round */
  byEntry: Map<Id, Map<string, DayItem>>;
  /** entry → day → how it went that day, whether or not it had a choice on it (a day's thread
   *  holds its lines by filing, daythreads.ts: a `mark` stands on its own) */
  outcomes: Map<Id, Map<string, DayOutcome>>;
}

/** Each entry's outcomes, from the outcomes table, checked. */
function outcomesFrom(rows: readonly unknown[]): Map<Id, Map<string, DayOutcome>> {
  const out = new Map<Id, Map<string, DayOutcome>>();
  for (const r of rows) {
    if (!isRow(r) || typeof r.entry !== "string" || typeof r.day !== "string" || !OUTCOMES.has(r.outcome)) continue;
    if (!out.has(r.entry)) out.set(r.entry, new Map());
    out.get(r.entry)?.set(r.day, r.outcome as DayOutcome);
  }
  return out;
}

/** The plans as the tables have them (livestore/planned.ts), read when asked (again after a plan
 *  fact: `stale`); what's put off until a day, as it stands (`schedule`). */
export class Plans {
  private kept: Kept | null = null;

  private readonly rows: (table: "plan_items" | "outcomes") => readonly unknown[];
  private readonly opens: Standing<string>;

  constructor(rows: (table: "plan_items" | "outcomes") => readonly unknown[], opens: Standing<string>) {
    this.rows = rows;
    this.opens = opens;
  }

  stale(): void {
    this.kept = null;
  }

  private get all(): Kept {
    if (this.kept) return this.kept;
    const k: Kept = { days: new Map(), byEntry: new Map(), outcomes: outcomesFrom(this.rows("outcomes")) };
    for (const r of this.rows("plan_items")) {
      const i = itemFrom(r);
      if (!i) continue;
      const { day, ...item } = i;
      if (!k.days.has(day)) k.days.set(day, new Map());
      k.days.get(day)?.set(item.entry, item);
      if (!k.byEntry.has(item.entry)) k.byEntry.set(item.entry, new Map());
      k.byEntry.get(item.entry)?.set(day, item);
    }
    return (this.kept = k);
  }

  /** day → entry → choice and outcome */
  get days(): ReadonlyMap<string, ReadonlyMap<Id, DayItem>> {
    return this.all.days;
  }

  /** Entries put off until a day (`opens`). */
  get waiting(): ReadonlyMap<Id, string> {
    return new Map(this.opens.entries());
  }

  /** How it went on that day, if said. */
  outcomeOn(day: string, entry: Id): DayOutcome | undefined {
    return this.all.outcomes.get(entry)?.get(day);
  }

  /** Every day it was marked done on (whether it's still on that day: daythreads.ts doneDays). */
  markedDone(entry: Id): string[] {
    return [...(this.all.outcomes.get(entry) ?? [])].filter(([, o]) => o === "done").map(([d]) => d);
  }

  /** An entry's choice for a day. */
  item(day: string, entry: Id): DayItem | undefined {
    return this.all.days.get(day)?.get(entry);
  }

  /** Every day an entry has a choice on (in or out), and the choice, in no particular order. */
  daysOf(entry: Id): ReadonlyMap<string, DayItem> {
    return this.all.byEntry.get(entry) ?? new Map<string, DayItem>();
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
const bySince = (a: DayItem, b: DayItem) => (a.since < b.since ? -1 : a.since > b.since ? 1 : 0);

/** A day's plan, as it was arranged (arrange.ts), else in the order it was
 *  made. Habits taken on aren't in it: they're kept, not done, and have no place in the day's
 *  order (habits.ts). */
export function planFor(m: Model, day: string): DayItem[] {
  const plan = [...(m.plans.days.get(day)?.values() ?? [])]
    .filter((item) => item.choice === "in" && visible(m.get(item.entry)))
    .sort(bySince);
  return inOrder(plan, m.arrangement.orderOf(day));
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

/** Is this a break's entry from an earlier log (time for an app)? It stood for time in the plan, not
 *  something written: it isn't in the day's log, nor Unsorted. */
