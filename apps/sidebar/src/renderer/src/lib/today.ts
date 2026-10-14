// What Today shows for any day, worked out from the model: the day's lists (each entry once,
// earlier sections winning), the sections the rows go in, and how each row about the day reads.
// A day gone by is a record (its plan with outcomes, and what else got time); today and later
// days are plans in the making, and today also asks after the pins that are due. Then the day's
// log: everything written that day, from every thread. The threads view (gt) has the rest: the
// threads by attention (Recent), then by structure (By area, areas.ts), then the entries in no
// thread.
import { aimText } from "$shared/aim";
import { breakOf } from "$shared/dayrows";
import { isThread, titleOf, type Entry, type Id, type Model } from "$shared/model";
import { pinsDue, type Pin } from "$shared/pins";
import {
  carryOver,
  dayOf,
  planFor,
  suggestions,
  waitingUntil,
  type Carried,
  type DayItem,
  type Suggestion,
  isBreak,
} from "$shared/plan";
import { alsoOn, focusMinutes, movedTo, wroteOn, type Also } from "$shared/record";
import type { Areas } from "./areas";
import type { Section, TopSection } from "./outline";
import { restOf, type MoreSection, type Rest } from "./lately";
import { pinSection } from "./pinview";
import { unsortedOf } from "./unsorted";
import { comingSection } from "./canvasview";
import {
  alsoRow,
  carriedRow,
  latelyRow,
  pastRow,
  plannedRow,
  startingRow,
  suggestedRow,
  type RowPlan,
} from "./plantext";
import { asking, type Asking } from "$shared/due";
import { daysBefore, nestRecent, QUIET_DAYS, recentOf } from "./recency";
import { clashesOf, dayInTime, doneIn, inTime, timesOf, type DayInTime } from "./dayplan";
import { leadsOf } from "./alongside";
import type { DayRow } from "$shared/daytime";

/** The day on screen, the day it is, and the time (open visits count up to it). */
export interface DayAt {
  day: string;
  today: string;
  now: number;
}

export type DayKind = "past" | "today" | "future";
export const kindOf = (day: string, today: string): DayKind =>
  day < today ? "past" : day > today ? "future" : "today";

/** A suggestion: put off until that day (or before), or among the threads active lately. */
type Suggested = Suggestion | { entry: Id; lately: true };

/** The day's lists. Carried over only on today; Also not on later days; Suggested not on days
 *  gone by; pins that are due, only today. */
export interface DayParts {
  carried: Carried[];
  /** What's still to do (a later or earlier day: all of it). */
  plan: DayItem[];
  /** Today: what's done of the plan, under its own folded heading (B in the user's Today). */
  done: DayItem[];
  /** Today: what's due and asking to be planned, its start day come (due.ts). */
  starting: Asking[];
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
  const carried = kind === "today" ? carryOver(m, day) : [];
  const { plan: all, time } = planIn(m, day, kind, now);
  const isDone = (i: DayItem): boolean => kind === "today" && !!time && doneIn(i, time);
  const plan = all.filter((i) => !isDone(i));
  const done = all.filter(isDone);
  const taken = new Set([...carried, ...all].map((i) => i.entry));
  const starting = kind === "today" ? once(asking(m, day), taken) : [];
  const also = kind === "future" ? [] : once(alsoOn(m, day, now), taken);
  const put = kind === "past" ? [] : once(suggestions(m, day), taken);
  const due = kind === "today" ? pinsDue(m, day) : [];
  // (A thread whose pin is due shows there, saying so, not as one active lately.)
  const active = kind === "past" ? [] : lately(m, day, recent, new Set([...taken, ...due.map((p) => p.entry)]));
  const suggested = [...put, ...once(active.slice(0, shown), taken)];
  const pins = once(due, taken);
  const rest = restOf(active.length, shown);
  return { carried, plan, done, starting, also, suggested, pins, rest, ...(time ? { time } : {}) };
}

/** The day's plan: in time on today and later days (as the phone has it), else as planned. */
function planIn(m: Model, day: string, kind: DayKind, now: number): { plan: DayItem[]; time?: DayInTime } {
  if (kind === "past") return { plan: planFor(m, day) };
  const time = dayInTime(m, day, now);
  return { plan: inTime(planFor(m, day), time), time };
}

const entriesOf = (m: Model, items: { entry: Id }[]): Entry[] =>
  items.map((i) => m.get(i.entry)).filter((e): e is Entry => !!e);

/** A break said as a fact of its own, as the Plan's row for it: there's no entry, so one stands
 *  in, never stored and in no thread (BreakLine draws it from the plan). */
const standIn = (i: DayItem): Entry => ({
  id: i.entry,
  text: i.app ?? "",
  attachments: [],
  createdAt: i.since,
  createdBy: "",
  versions: 0,
  filings: new Map(),
  members: new Set(),
  state: "none",
  activeAt: i.since,
});

/** The plan's rows: a break said as a fact of its own has no entry, so it stands in for one. */
const planEntries = (m: Model, plan: readonly DayItem[]): Entry[] =>
  plan.map((i) => m.get(i.entry) ?? (i.app ? standIn(i) : undefined)).filter((e): e is Entry => !!e);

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

/** Everything written that day (not threads, nor the names of tasks, nor breaks), from every
 *  thread and none,
 *  in the order it was written: the day's log. */
function logOf(m: Model, day: string): Entry[] {
  return [...m.entries.values()]
    .filter(
      (e) =>
        !e.deleted &&
        !isThread(e) &&
        !m.tasks.isName(e.id) &&
        !isBreak(m, e.id) &&
        dayOf(Date.parse(e.createdAt)) === day,
    )
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
}

/** Today: the day (what's carried over, the plan, what else got time, what's suggested), today
 *  what Canvas says is coming up (canvasview.ts), what's unsorted (unsorted.ts, the first
 *  `unsorted` of it) and the pins that are due, then the
 *  log, everything written that day. The threads are in their own view (threadsTop). */
export function topSections(m: Model, parts: DayParts, at: DayAt, unsorted = 0): Top {
  const { carried, plan, done, starting, also, suggested, pins } = parts;
  const sections: TopSection[] = [
    { section: "carried", entries: entriesOf(m, carried) },
    { section: "plan", entries: planEntries(m, plan) },
    { section: "starting", entries: entriesOf(m, starting) },
    { section: "done", entries: planEntries(m, done) },
    { section: "also", entries: entriesOf(m, also) },
    { section: "suggested", entries: entriesOf(m, suggested) },
  ];
  const isToday = kindOf(at.day, at.today) === "today";
  if (isToday) sections.push(comingSection(m, at.today));
  const loose = isToday ? unsortedOf(m, at.now) : [];
  sections.push({ section: "unsorted", entries: loose.slice(0, unsorted) });
  if (kindOf(at.day, at.today) !== "past") sections.push(pinSection(m, "pins", pins));
  sections.push({ section: "log", entries: logOf(m, at.day) });
  return { sections, rests: { suggested: parts.rest, unsorted: restOf(loose.length, unsorted) }, waiting: {} };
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

/** A break (time for an app) as a pause: called by its app, its why, where in its task. */
function withPause(m: Model, i: DayItem, row: RowPlan): RowPlan {
  if (!i.app) return row;
  const b = breakOf(m, m.get(i.entry), i.app, i.why);
  const pause = { name: b.title, ...(b.why ? { why: b.why } : {}) };
  return { ...row, pause: i.into !== undefined ? { ...pause, into: i.into } : pause };
}

/** Planned alongside another (W10): indented under it, and saying so first. */
const withLead = (lead: DayRow | undefined, row: RowPlan): RowPlan =>
  lead ? { ...row, alongside: true, details: [{ text: `with ${lead.title}` }, ...row.details] } : row;

/** Under a row: that day's aim, and the latest thing written in it that day. */
function linesOf(m: Model, entry: Id, day: string): Pick<RowPlan, "aim" | "wrote"> {
  const aim = aimText(m, entry, day);
  const wrote = wroteOn(m, entry, day);
  const last = wrote.at(-1);
  return { ...(aim ? { aim } : {}), ...(last ? { wrote: { title: titleOf(last), more: wrote.length - 1 } } : {}) };
}

/** How each row in the day's sections reads (limits and Also fill with the clock). A carried row
 *  is about the day it was carried from: its aim and what was written then. */
export function rowPlansOf(m: Model, parts: DayParts, { day, today, now }: DayAt): Map<Id, RowPlan> {
  const leads = parts.time ? leadsOf(parts.time) : new Map<Id, DayRow>();
  const planned = (i: DayItem): RowPlan => withLead(leads.get(i.entry), withPause(m, i, plannedIn(i)));
  const plannedIn = (i: DayItem): RowPlan => {
    const spent = i.limit ? focusMinutes(m, i.entry, day, now) : 0;
    if (day < today) return pastRow(i, spent, movedTo(m, i.entry, day), today);
    const row = plannedRow(i, spent);
    if (!parts.time) return row;
    // In time: when it's fixed, and how long; a limit filling with focus says how far, in its place.
    const fill = spent > 0 ? row.details.find((d) => d.text !== i.at) : undefined;
    const clashes = clashesOf(i.entry, parts.time);
    return { ...row, details: timesOf(i.entry, parts.time, fill), ...(clashes.length ? { clashes } : {}) };
  };
  const row = (entry: Id, plan: RowPlan, on = day): [Id, RowPlan] => [entry, { ...plan, ...linesOf(m, entry, on) }];
  return new Map<Id, RowPlan>([
    ...parts.carried.map((c) => row(c.entry, carriedRow(c, today), c.day)),
    ...[...parts.plan, ...parts.done].map((i) => row(i.entry, planned(i))),
    ...parts.starting.map((a) => row(a.entry, startingRow(a, today))),
    ...parts.also.map((a) => row(a.entry, alsoRow(a.minutes))),
    ...parts.suggested.map((s): [Id, RowPlan] => [s.entry, "lately" in s ? latelyRow : suggestedRow(s, today)]),
  ]);
}
