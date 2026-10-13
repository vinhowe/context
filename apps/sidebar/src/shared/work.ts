// Working on each day's rows (docs/working-on-the-plan.md): a row runs while a task named by it is
// current (W11: tasks are the only tracking, tasks.ts), and what's left of it is said. The
// stretches here are the tasks', in minutes of the row's day, each with how many tasks were
// current then (they share the clock, W3); what they add up to is working.ts's.
import type { Envelope, Id } from "./events";
import type { Draft, Model } from "./model";
import { hhmm, minuteOf } from "./daytime";
import { addDays, dayStart } from "./plan";
import type { Estimate, Stretch } from "./working";

const keyOf = (day: string, entry: Id) => `${day} ${entry}`;

export class Works {
  private readonly estimates = new Map<string, Estimate>();

  estimate(day: string, entry: Id, e: Estimate | undefined): void {
    if (e) this.estimates.set(keyOf(day, entry), e);
    else this.estimates.delete(keyOf(day, entry));
  }

  estimateOn(day: string, entry: Id): Estimate | undefined {
    return this.estimates.get(keyOf(day, entry));
  }

  /** Everything said, for the property tests. */
  all(): [string, Estimate][] {
    return [...this.estimates].sort(([a], [b]) => (a < b ? -1 : 1));
  }
}

/** A task's stretches within a day, in minutes of it (an open one, still current). */
interface Within {
  task: Id;
  from: number;
  to?: number;
}

/** A day's bounds (ms), its midnight, where its evening ends (a minute of it), and whether it's over. */
interface Bounds {
  begin: number;
  end: number;
  midnight: number;
  evening: number;
  over: boolean;
}

/** A minute of the day a moment (ms) is. */
const minuteIn = (t: number, b: Bounds): number => Math.floor((t - b.midnight) / 60_000);

/** Where a stretch that's on a day ends there (a minute; none: still going). W8: when the day is
 *  `over`, one still current is left at the end of its evening. */
function endIn(to: number | undefined, from: number, b: Bounds): number | undefined {
  if (to !== undefined) return minuteIn(Math.min(to, b.end), b);
  return b.over ? Math.max(from, b.evening) : undefined;
}

/** A task's stretch (ms) within a day, in minutes of it, if it's on it at all. W8: one still current
 *  from an earlier day was left at the end of that day's evening, so it's not on this one. */
function clipped(task: Id, s: { from: number; to?: number }, b: Bounds): Within[] {
  if (s.to === undefined && s.from < b.begin) return [];
  const from = Math.max(s.from, b.begin);
  if (from >= b.end || (s.to !== undefined && s.to <= from)) return [];
  const a = minuteIn(from, b);
  const z = endIn(s.to, a, b);
  return z !== undefined && z <= a ? [] : [{ task, from: a, ...(z === undefined ? {} : { to: z }) }];
}

/** Every task's stretches on a day, in minutes of it (from its midnight; past midnight, more). */
function within(m: Model, day: string, over: boolean): Within[] {
  const b: Bounds = {
    begin: dayStart(day).getTime(),
    end: dayStart(addDays(day, 1)).getTime(),
    midnight: new Date(dayStart(day)).setHours(0, 0, 0, 0),
    evening: minuteOf(m.arrangement.divisionOn(day).end) ?? 22 * 60,
    over,
  };
  return m.tasks.list().flatMap((t) => m.tasks.stretchesOf(t.id).flatMap((s) => clipped(t.id, s, b)));
}

/** How many of the stretches are current at minute `at`. */
const currentAt = (all: readonly Within[], at: number): number =>
  all.filter((s) => s.from <= at && (s.to === undefined || at < s.to)).length;

/** W11: a row's stretches on a day, from the tasks named by it: when one was current, each piece
 *  with how many tasks were current then, if more than one (W3: they share the clock). `over`: the
 *  day has ended (W8). */
export function ranOf(m: Model, day: string, entry: Id, over = false): Stretch[] {
  const mine = new Set(m.tasks.namedBy(entry).map((t) => t.id));
  if (mine.size === 0) return [];
  const all = within(m, day, over);
  const own = all.filter((s) => mine.has(s.task)).sort((a, b) => a.from - b.from);
  const cuts = [...new Set(all.flatMap((s) => (s.to === undefined ? [s.from] : [s.from, s.to])))].sort((a, b) => a - b);
  const out: Stretch[] = [];
  for (const s of merged(own)) {
    const inside = cuts.filter((c) => c > s.from && (s.to === undefined || c < s.to));
    [s.from, ...inside].forEach((from, i) => {
      const to = inside[i] ?? s.to;
      const n = currentAt(all, from);
      out.push({ from, ...(to === undefined ? {} : { to }), ...(n > 1 ? { share: n } : {}) });
    });
  }
  return out;
}

/** Stretches that overlap or touch, as one. */
function merged(sorted: readonly Within[]): { from: number; to?: number }[] {
  const out: { from: number; to?: number }[] = [];
  for (const s of sorted) {
    const last = out.at(-1);
    if (last && (last.to === undefined || s.from <= last.to)) {
      if (last.to !== undefined) last.to = s.to === undefined ? undefined : Math.max(last.to, s.to);
    } else out.push({ from: s.from, ...(s.to === undefined ? {} : { to: s.to }) });
  }
  return out;
}

type WorkType = "start" | "stop" | "estimate";

export const WORK_APPLY: { [K in WorkType]: (m: Model, ev: Envelope<K>) => void } = {
  // (From before W11: a row's running is its tasks' now, and these aren't read.)
  start: () => undefined,
  stop: () => undefined,
  estimate: (m, { data }) => {
    const at = minuteOf(data.at);
    if (at === undefined || !m.entries.has(data.entry)) return;
    m.works.estimate(data.day, data.entry, data.left === null ? undefined : { left: data.left, at });
  },
};

interface Ctx {
  model: Model;
  isNew: (id: Id) => boolean;
}

export const WORK_UNDO = {
  start: (): Draft[] => [],
  stop: (): Draft[] => [],
  estimate: ({ data }: { data: Envelope<"estimate">["data"] }, { model, isNew }: Ctx): Draft[] => {
    if (isNew(data.entry)) return [];
    const e = model.works.estimateOn(data.day, data.entry);
    const left = e?.left ?? null;
    return [{ type: "estimate", data: { ...data, left, at: e ? hhmm(e.at) : data.at } }];
  },
};
