// What Today shows for any day, worked out from the model: the day's own thread (the user,
// 2026-11-10: "Today should be a full featured thread"), one part at a time. The day is its Plan
// (its lines, each entry once) and, today, what yesterday left open and what's done; the week and
// the month are their buffers (buffers.ts); the log is everything written that day, from every
// thread. Each part is a pane of its own (panes.svelte.ts); how each row reads is dayrowplans.ts.
// The threads view (gt) has the threads: by attention (Recent), then by structure (By area,
// areas.ts), then the entries in no thread.
import { isThread, type Entry, type Id, type Model } from "$shared/model";
import { fromYesterday, type FromYesterday } from "$shared/yesterday";
import { dayOf, planFor, waitingUntil, type DayItem, isBreak } from "$shared/plan";
import { queueOf } from "$shared/buffers";
import type { Areas } from "./areas";
import type { Section, TopSection } from "./outline";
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

/** Which part of a day is on screen: its Plan, its week's or month's buffer, or its log. */
export type Part = "day" | "week" | "month" | "log";

/** On the week or the month: in its buffer. */
interface Queued {
  entry: Id;
}

/** The day's lists. What yesterday left open (yesterday.ts) only on today, folded apart from the
 *  Plan. */
export interface DayParts {
  /** What's in the month's buffer (buffers.ts), the day's month, in its order. */
  month: Queued[];
  /** What's in the week's buffer, the day's week, in its order. */
  week: Queued[];
  /** Today: what yesterday left open, offered to borrow, finish or let go (never on the Plan). */
  yesterday: FromYesterday[];
  /** What's still to do (a later or earlier day: all of it). */
  plan: DayItem[];
  /** Today: what's done of the plan, under its own folded heading. */
  done: DayItem[];
  /** Today and later days: the day laid out in time, as the phone lays it out (dayplan.ts). */
  time?: DayInTime;
}

export function dayParts(m: Model, { day, today, now }: DayAt): DayParts {
  const kind = kindOf(day, today);
  const yesterday = kind === "today" ? fromYesterday(m, day) : [];
  const { plan: all, time } = planIn(m, day, kind, now);
  const { plan, done } = doneOf(all, kind === "today" ? time : undefined);
  const month = queueOf(m, "month", day).map((e) => ({ entry: e.id }));
  const week = queueOf(m, "week", day).map((e) => ({ entry: e.id }));
  return { month, week, yesterday, plan, done, ...(time ? { time } : {}) };
}

/** Today: what's done of the plan, apart from what's still to do. */
function doneOf(all: DayItem[], time: DayInTime | undefined): Pick<DayParts, "plan" | "done"> {
  const isDone = (i: DayItem): boolean => !!time && i.outcome === "done";
  return { plan: all.filter((i) => !isDone(i)), done: all.filter(isDone) };
}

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

/** In a week's or a month's buffer: shown there, so not in the log too (the user, 2026-11-09: a
 *  line written in This week "jumped me to the bottom of the page where it's been put in the daily
 *  log"). */
const inBuffer = (m: Model, e: Entry): boolean => [...e.filings.keys()].some((t) => m.buffers.has(t));

/** Everything written that day (not threads or buffers, nor what's in one, nor the names of tasks,
 *  nor breaks), from every thread and none, in the order it was written: the day's log. */
export function logOf(m: Model, day: string): Entry[] {
  return [...m.entries.values()]
    .filter(
      (e) =>
        !e.deleted &&
        !isThread(e) &&
        !m.buffers.has(e.id) &&
        !inBuffer(m, e) &&
        !m.tasks.isName(e.id) &&
        !isBreak(m, e.id) &&
        dayOf(Date.parse(e.createdAt)) === day,
    )
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
}

/** The sections of one part of a day: the day's Plan (today, then what yesterday left open and
 *  what's done), the week's or the month's buffer, or the day's log. */
export function topSections(m: Model, parts: DayParts, at: DayAt, part: Part = "day"): Top {
  const sections: TopSection[] =
    part === "week" || part === "month"
      ? [{ section: part, entries: entriesOf(m, parts[part]) }]
      : part === "log"
        ? [{ section: "log", entries: logOf(m, at.day) }]
        : [
            { section: "plan", entries: entriesOf(m, parts.plan) },
            { section: "yesterday", entries: entriesOf(m, parts.yesterday) },
            { section: "done", entries: entriesOf(m, parts.done) },
          ];
  return { sections, waiting: {} };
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
    waiting: { recent: areas.threads.filter(later).length, unfiled: unfiled.filter(later).length },
  };
}
