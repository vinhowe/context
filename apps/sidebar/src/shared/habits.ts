// Habits: what's kept rather than done ("Floss", "No coffee"), as the phone keeps them (DESIGN.md,
// Habits). A habit asks to be taken on every day or every week (`habit`, from a day on), or is
// taken on for one day only (a commit that says `habit`); taken on for longer, it stands (`stand`,
// until a day or for good; `withdraw`, day by day again). How each day went is the plan's `mark`
// (kept: done; or slipped, or skipped), not today is `decline`, words about a day are filed in the
// habit with that `day`, and a day reviewed is `close`d. Like where the parts of the day start
// (arrange.ts), what holds from a day on holds until another word from a later day: an earlier day
// keeps its own. A habit is a thread: its words go in it.
import type { Envelope, Id } from "./events";
import type { Model } from "./model";

export type Period = "day" | "week";

/** For each entry, what was said from each day on (latest said for a day wins). */
type Said<T> = Map<Id, Map<string, T>>;

function sayFrom<T>(said: Said<T>, entry: Id, from: string, value: T): void {
  let days = said.get(entry);
  if (!days) said.set(entry, (days = new Map<string, T>()));
  days.set(from, value);
}

/** What holds on a day: the latest said from on or before it. */
function holding<T>(said: Said<T>, entry: Id, day: string): T | undefined {
  let best: string | undefined;
  const days = said.get(entry);
  for (const from of days?.keys() ?? []) if (from <= day && (best === undefined || from > best)) best = from;
  return best === undefined ? undefined : days?.get(best);
}

/** A standing commitment: until a day (null: for good), or withdrawn. */
type Standing = { until: string | null } | "withdrawn";

export class Habits {
  private readonly per: Said<Period | null> = new Map();
  private readonly stands: Said<Standing> = new Map();
  private readonly closed = new Set<string>();

  habit({ data }: Envelope<"habit">): void {
    sayFrom(this.per, data.entry, data.from, data.per);
  }

  stand({ data }: Envelope<"stand">): void {
    sayFrom(this.stands, data.entry, data.from, { until: data.until });
  }

  withdraw({ data }: Envelope<"withdraw">): void {
    sayFrom(this.stands, data.entry, data.from, "withdrawn");
  }

  close({ data }: Envelope<"close">): void {
    if (data.on === false) this.closed.delete(data.day);
    else this.closed.add(data.day);
  }

  /** How often it asks on a day, if it's a habit then. */
  perOn(entry: Id, day: string): Period | undefined {
    return holding(this.per, entry, day) ?? undefined;
  }

  /** Whether it's ever been a habit (then it's a thread: its words go in it). */
  isHabit(entry: Id): boolean {
    return [...(this.per.get(entry)?.values() ?? [])].some((p) => p !== null);
  }

  /** As said for exactly that day, if it was. */
  saidFor(entry: Id, from: string): { per?: Period | null; standing?: Standing } {
    return { per: this.per.get(entry)?.get(from), standing: this.stands.get(entry)?.get(from) };
  }

  /** Taken on for that day by a standing commitment. */
  standingOn(entry: Id, day: string): Standing | undefined {
    const s = holding(this.stands, entry, day);
    return s !== undefined && s !== "withdrawn" && (s.until === null || day < s.until) ? s : undefined;
  }

  isClosed(day: string): boolean {
    return this.closed.has(day);
  }
}

export const HABIT_APPLY: {
  habit: (m: Model, ev: Envelope<"habit">) => void;
  stand: (m: Model, ev: Envelope<"stand">) => void;
  withdraw: (m: Model, ev: Envelope<"withdraw">) => void;
  close: (m: Model, ev: Envelope<"close">) => void;
} = {
  habit: (m, ev) => {
    const e = m.entries.get(ev.data.entry);
    if (!e) return;
    m.habits.habit(ev);
    if (m.habits.isHabit(e.id)) e.habit = true;
    else delete e.habit;
  },
  stand: (m, ev) => {
    if (m.entries.has(ev.data.entry)) m.habits.stand(ev);
  },
  withdraw: (m, ev) => {
    if (m.entries.has(ev.data.entry)) m.habits.withdraw(ev);
  },
  close: (m, ev) => {
    m.habits.close(ev);
  },
};
