// What Today shows for any day, worked out from the model: the day's lists (each entry once,
// earlier sections winning) and the sections the rows go in (how each row reads: dayrowplans.ts).
// A day gone by is a record (its plan with outcomes, and what else got time); today and later
// days are plans in the making, and today also asks after the pins that are due. Then the day's
// log: everything written that day, from every thread. The threads view (gt) has the rest: the
// threads by attention (Recent), then by structure (By area, areas.ts), then the entries in no
// thread.
import { isThread, type Entry, type Id, type Model } from "$shared/model";
import { pinsDue, type Pin } from "$shared/pins";
import { fromYesterday, type FromYesterday } from "$shared/yesterday";
import { dayOf, planFor, suggestions, waitingUntil, type DayItem, type Suggestion, isBreak } from "$shared/plan";
import { weekOf } from "$shared/weeks";
import { queueOf } from "$shared/buffers";
import { alsoOn, type Also } from "$shared/record";
import type { Areas } from "./areas";
import type { Section, TopSection } from "./outline";
import { restOf, type MoreSection, type Rest } from "./lately";
import { pinSection } from "./pinview";
import { canvasStarting as canvasStartingOn, type DueRow } from "./duesoon";
import { asking, type Asking } from "$shared/due";
import { daysBefore, nestRecent, QUIET_DAYS, recentOf } from "./recency";
import { dayInTime, inTime, type DayInTime } from "./dayplan";

/** The day on screen, the day it is, and the time (open visits count up to it). */
export interface DayAt {
  day: string;
  today: string;
  now: number;
}

export type DayKind = "past" | "today" | "future";
export const kindOf = (day: string, today: string): DayKind =>
  day < today ? "past" : day > today ? "future" : "today";

/** On the week or the month: in its buffer, or an aim the phone said (with a rough length). */
interface Queued {
  entry: Id;
  minutes?: number;
}

/** A suggestion: put off until that day (or before), or among the threads active lately. */
type Suggested = Suggestion | { entry: Id; lately: true };

/** The day's lists. What yesterday left open (yesterday.ts) only on today, folded apart from the
 *  Plan; Also not on later days; Suggested not on days gone by; pins that are due, only today. */
export interface DayParts {
  /** What's in the month's buffer (buffers.ts), the day's month, in its order. */
  month: Queued[];
  /** What's in the week's buffer, then the aims the phone said for it (weeks.ts). */
  week: Queued[];
  /** Today: what yesterday left open, offered to borrow, finish or let go (never on the Plan). */
  yesterday: FromYesterday[];
  /** What's still to do (a later or earlier day: all of it). */
  plan: DayItem[];
  /** Today: what's done of the plan, under its own folded heading (B in the user's Today). */
  done: DayItem[];
  /** Today: what's due and asking to be planned, its start day come (due.ts). */
  starting: Asking[];
  /** Today: Canvas's items not taken up whose start day has come (duesoon.ts), standing in. */
  canvasStarting: DueRow[];
  also: Also[];
  suggested: Suggested[];
  pins: Pin[];
  /** Threads active lately left out of Suggested, behind its "more" line (lately.ts). */
  rest: Rest;
  /** Today and later days: the day laid out in time, as the phone lays it out (dayplan.ts). */
  time?: DayInTime;
}

/** Of `recent` (the threads, most recently active first), those to suggest for the day: not
 *  shown above (`taken`), decided about for it already (planned, or not that day), nor waiting
 *  for a later day. */
function lately(m: Model, day: string, recent: readonly Entry[], taken: ReadonlySet<Id>): Suggested[] {
  return recent
    .filter((t) => !taken.has(t.id) && !m.plans.item(day, t.id) && waitingUntil(m, t.id, day) === undefined)
    .map((t) => ({ entry: t.id, lately: true }));
}

/** Each entry once, earlier lists winning: the items not shown yet (`taken` then has them too).
 *  So an entry pinned in two threads shows once. */
function once<T extends { entry: Id }>(items: T[], taken: Set<Id>): T[] {
  const out: T[] = [];
  for (const i of items) {
    if (taken.has(i.entry)) continue;
    taken.add(i.entry);
    out.push(i);
  }
  return out;
}

/** `recent`: the threads, most recently active first, of which Suggested shows the first `shown`
 *  not already in the day. */
export function dayParts(m: Model, { day, today, now }: DayAt, recent: readonly Entry[] = [], shown = 0): DayParts {
  const kind = kindOf(day, today);
  const { yesterday, due } =
    kind === "today" ? { yesterday: fromYesterday(m, day), due: pinsDue(m, day) } : NONE_ASKING;
  const { plan: all, time } = planIn(m, day, kind, now);
  const { plan, done } = doneOf(all, kind === "today" ? time : undefined);
  const month = queueOf(m, "month", day).map((e) => ({ entry: e.id }));
  const week = weekOn(m, day);
  // (An aim shows in its month or week and, if it's on the day too, there: not again below.)
  const taken = new Set([...yesterday, ...all, ...week, ...month].map((i) => i.entry));
  const { starting, canvasStarting } = kind === "today" ? startingOn(m, day, taken) : NONE_STARTING;
  const also = kind === "future" ? [] : once(alsoOn(m, day, now), taken);
  const put = kind === "past" ? [] : once(suggestions(m, day), taken);
  // (A thread whose pin is due shows there, saying so, not as one active lately.)
  const active = kind === "past" ? [] : lately(m, day, recent, new Set([...taken, ...due.map((p) => p.entry)]));
  const suggested = [...put, ...once(active.slice(0, shown), taken)];
  const pins = once(due, taken);
  const rest = restOf(active.length, shown);
  return {
    month,
    week,
    yesterday,
    plan,
    done,
    starting,
    canvasStarting,
    also,
    suggested,
    pins,
    rest,
    ...(time ? { time } : {}),
  };
}

/** Today: what's done of the plan, apart from what's still to do. */
function doneOf(all: DayItem[], time: DayInTime | undefined): Pick<DayParts, "plan" | "done"> {
  const isDone = (i: DayItem): boolean => !!time && i.outcome === "done";
  return { plan: all.filter((i) => !isDone(i)), done: all.filter(isDone) };
}

/** The week's buffer, then the aims the phone said for it, each once. */
function weekOn(m: Model, day: string): Queued[] {
  const queued = queueOf(m, "week", day).map((e): Queued => ({ entry: e.id }));
  const aims = m.weeks.aimsOf(weekOf(day)).filter((a) => !!m.get(a.entry) && !m.get(a.entry)?.deleted);
  return once(
    [...queued, ...aims.map((a) => ({ entry: a.entry, ...(a.minutes ? { minutes: a.minutes } : {}) }))],
    new Set(),
  );
}

const NONE_ASKING: { yesterday: FromYesterday[]; due: Pin[] } = { yesterday: [], due: [] };
const NONE_STARTING: Pick<DayParts, "starting" | "canvasStarting"> = { starting: [], canvasStarting: [] };

/** Today: what's due and asking, and Canvas's items whose start day has come. */
const startingOn = (m: Model, day: string, taken: Set<Id>): Pick<DayParts, "starting" | "canvasStarting"> => ({
  starting: once(asking(m, day), taken),
  canvasStarting: canvasStartingOn(m, day),
});

/** The day's plan: in time on today and later days (as the phone has it), else as planned. */
function planIn(m: Model, day: string, kind: DayKind, now: number): { plan: DayItem[]; time?: DayInTime } {
  if (kind === "past") return { plan: planFor(m, day) };
  const time = dayInTime(m, day, now);
  return { plan: inTime(planFor(m, day), time), time };
}

const entriesOf = (m: Model, items: { entry: Id }[]): Entry[] =>
  items.map((i) => m.get(i.entry)).filter((e): e is Entry => !!e);

interface Top {
  sections: TopSection[];
  /** What's left out of the lists that show five at a time (lately.ts). */
  rests: Partial<Record<MoreSection, Rest>>;
  /** How many threads (said under Recent) and entries in no thread are left out because they're
   *  waiting for a later day. */
  waiting: Partial<Record<Section, number>>;
}

/** Recent, by attention, of the unfinished `threads` not shown above nor waiting; then By area,
 *  the structure, whole: every area, whatever shows above it too, by the latest activity within
 *  it, the quiet ones (none for QUIET_DAYS) behind one line. */
function threadSections(threads: readonly Entry[], areas: Areas, now: number): TopSection[] {
  const { tops: recent, under } = nestRecent(recentOf(threads, areas, now), (id) => areas.parents(id));
  const tops = areas.tops;
  const since = daysBefore(now, QUIET_DAYS);
  const quiet = (t: Entry): boolean => areas.within(t.id) < since;
  return [
    { section: "recent", entries: recent, areas, under },
    { section: "areas", entries: tops.filter((t) => !quiet(t)), quiet: tops.filter(quiet), areas },
  ];
}

/** Everything written that day (not threads or buffers, nor the names of tasks, nor breaks), from every
 *  thread and none,
 *  in the order it was written: the day's log. */
function logOf(m: Model, day: string): Entry[] {
  return [...m.entries.values()]
    .filter(
      (e) =>
        !e.deleted &&
        !isThread(e) &&
        !m.buffers.has(e.id) &&
        !m.tasks.isName(e.id) &&
        !isBreak(m, e.id) &&
        dayOf(Date.parse(e.createdAt)) === day,
    )
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
}

/** Today: the day (the plan, what yesterday left open, what else got time, what's suggested), today
 *  what Canvas says is coming up (canvasview.ts), what's unsorted (unsorted.ts, the first
 *  `unsorted` of it) and the pins that are due, then the
 *  log, everything written that day. The threads are in their own view (threadsTop). */
export function topSections(m: Model, parts: DayParts, at: DayAt, unsorted = 0): Top {
  const { yesterday, plan, done, starting, also, suggested, pins } = parts;
  const isToday = kindOf(at.day, at.today) === "today";
  const sections: TopSection[] = [
    { section: "month", entries: entriesOf(m, parts.month) },
    { section: "week", entries: entriesOf(m, parts.week) },
    { section: "plan", entries: entriesOf(m, plan) },
    { section: "yesterday", entries: entriesOf(m, yesterday) },
    { section: "starting", entries: [...entriesOf(m, starting), ...parts.canvasStarting.map((r) => r.entry)] },
    { section: "done", entries: entriesOf(m, done) },
  ];
  // Today, what else got time is in the log, and what's to choose from is behind the choosing line
  // (C's finder): Also, Suggested, Coming up and Unsorted are a day gone by's or a later day's.
  if (!isToday) sections.push({ section: "also", entries: entriesOf(m, also) });
  if (!isToday) sections.push({ section: "suggested", entries: entriesOf(m, suggested) });
  if (kindOf(at.day, at.today) !== "past") sections.push(pinSection(m, "pins", pins));
  sections.push({ section: "log", entries: logOf(m, at.day) });
  return { sections, rests: { suggested: parts.rest, unsorted: restOf(0, unsorted) }, waiting: {} };
}

/** The threads view: the unfinished threads in Recent and By area (from `areas`), and the entries
 *  in no thread, less what's waiting for a later day (By area aside: it's every area). */
export function threadsTop(m: Model, at: DayAt, areas: Areas): Top {
  const later = (e: Entry) => waitingUntil(m, e.id, at.day) !== undefined;
  const unfiled = m.unfiled();
  return {
    sections: [
      ...threadSections(
        areas.threads.filter((e) => !later(e)),
        areas,
        at.now,
      ),
      { section: "unfiled", entries: unfiled.filter((e) => !later(e)) },
    ],
    rests: {},
    waiting: { recent: areas.threads.filter(later).length, unfiled: unfiled.filter(later).length },
  };
}
