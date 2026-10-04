// What Today shows for any day, worked out from the model: the day's lists (each entry once,
// earlier sections winning), the sections the rows go in, and how each row about the day reads.
// A day gone by is a record (its plan with outcomes, and what else got time); today and later
// days are plans in the making, followed by everything else: the threads by attention (Recent),
// then by structure (By area, areas.ts), then the entries in no thread. Today also asks after the
// pins that are due.
import { aimText } from "$shared/aim";
import { titleOf, type Entry, type Id, type Model } from "$shared/model";
import { pinsDue, type Pin } from "$shared/pins";
import {
  carryOver,
  planFor,
  suggestions,
  waitingUntil,
  type Carried,
  type DayItem,
  type Suggestion,
} from "$shared/plan";
import { alsoOn, focusMinutes, movedTo, wroteOn, type Also } from "$shared/record";
import type { Areas } from "./areas";
import type { Section, TopSection } from "./outline";
import { pinSection } from "./pinview";
import { alsoRow, carriedRow, pastRow, plannedRow, suggestedRow, type RowPlan } from "./plantext";
import { daysBefore, QUIET_DAYS, recentOf } from "./recency";

/** The day on screen, the day it is, and the time (open visits count up to it). */
export interface DayAt {
  day: string;
  today: string;
  now: number;
}

export type DayKind = "past" | "today" | "future";
export const kindOf = (day: string, today: string): DayKind =>
  day < today ? "past" : day > today ? "future" : "today";

/** The day's lists. Carried over only on today; Also not on later days; Suggested not on days
 *  gone by; pins that are due, only today. */
export interface DayParts {
  carried: Carried[];
  plan: DayItem[];
  also: Also[];
  suggested: Suggestion[];
  pins: Pin[];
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

export function dayParts(m: Model, { day, today, now }: DayAt): DayParts {
  const kind = kindOf(day, today);
  const carried = kind === "today" ? carryOver(m, day) : [];
  const plan = planFor(m, day);
  const taken = new Set([...carried, ...plan].map((i) => i.entry));
  const also = kind === "future" ? [] : once(alsoOn(m, day, now), taken);
  const suggested = kind === "past" ? [] : once(suggestions(m, day), taken);
  const pins = kind === "today" ? once(pinsDue(m, day), taken) : [];
  return { carried, plan, also, suggested, pins };
}

const entriesOf = (m: Model, items: { entry: Id }[]): Entry[] =>
  items.map((i) => m.get(i.entry)).filter((e): e is Entry => !!e);

interface Top {
  sections: TopSection[];
  /** How many threads (said under Recent) and entries in no thread are left out because they're
   *  waiting for a later day. */
  waiting: Partial<Record<Section, number>>;
}

/** The unfinished threads not shown above nor waiting: Recent, by attention; then the areas not
 *  in it, by the latest activity within them, the quiet ones (none for QUIET_DAYS) behind one
 *  line. Threads inside an area show in its fold, wherever else they show. */
function threadSections(threads: readonly Entry[], areas: Areas, now: number): TopSection[] {
  const recent = recentOf(threads, areas.activity, now);
  const left = new Set(threads.filter((t) => !recent.includes(t)).map((t) => t.id));
  const tops = areas.tops.filter((t) => left.has(t.id));
  const since = daysBefore(now, QUIET_DAYS);
  const quiet = (t: Entry): boolean => areas.within(t.id) < since;
  return [
    { section: "recent", entries: recent, areas },
    { section: "areas", entries: tops.filter((t) => !quiet(t)), quiet: tops.filter(quiet), areas },
  ];
}

/** The day's sections; on today and later days, then (today) the pins that are due, the
 *  unfinished threads (in Recent and By area, from `areas`) and the entries in no thread, less
 *  what's shown above and what's waiting for a later day. */
export function topSections(m: Model, parts: DayParts, at: DayAt, areas: Areas): Top {
  const { day, today, now } = at;
  const { carried, plan, also, suggested, pins } = parts;
  const sections: TopSection[] = [
    { section: "carried", entries: entriesOf(m, carried) },
    { section: "plan", entries: entriesOf(m, plan) },
    { section: "also", entries: entriesOf(m, also) },
    { section: "suggested", entries: entriesOf(m, suggested) },
  ];
  if (kindOf(day, today) === "past") return { sections, waiting: {} };
  const shown = new Set([...carried, ...plan, ...also, ...suggested, ...pins].map((i) => i.entry));
  const later = (e: Entry) => waitingUntil(m, e.id, day) !== undefined;
  const rest = areas.threads.filter((e) => !shown.has(e.id));
  const unfiled = m.unfiled().filter((e) => !shown.has(e.id));
  sections.push(
    pinSection(m, "pins", pins),
    ...threadSections(
      rest.filter((e) => !later(e)),
      areas,
      now,
    ),
    { section: "unfiled", entries: unfiled.filter((e) => !later(e)) },
  );
  return { sections, waiting: { recent: rest.filter(later).length, unfiled: unfiled.filter(later).length } };
}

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
  const planned = (i: DayItem): RowPlan => {
    const spent = i.limit ? focusMinutes(m, i.entry, day, now) : 0;
    return day < today ? pastRow(i, spent, movedTo(m, i.entry, day), today) : plannedRow(i, spent);
  };
  const row = (entry: Id, plan: RowPlan, on = day): [Id, RowPlan] => [entry, { ...plan, ...linesOf(m, entry, on) }];
  return new Map<Id, RowPlan>([
    ...parts.carried.map((c) => row(c.entry, carriedRow(c, today), c.day)),
    ...parts.plan.map((i) => row(i.entry, planned(i))),
    ...parts.also.map((a) => row(a.entry, alsoRow(a.minutes))),
    ...parts.suggested.map((s): [Id, RowPlan] => [s.entry, suggestedRow(s, today)]),
  ]);
}
