// The threads view's sections and a day's log, worked out from the model. Today itself is a day's
// own thread (docs/day-threads.md: view.svelte.ts opens it). The threads view (gt) has the threads:
// by attention (Recent) and structure (By area, areas.ts), or toggled (gs) to a flat ranked list
// by direct live entry count (Largest), followed by the entries in no thread; the day's log (gL)
// is everything written that day, from every thread.
import { isThread, type Entry, type Id, type Model } from "$shared/model";
import { dayOf, waitingUntil } from "$shared/plan";
import type { Areas } from "./areas";
import type { Section, TopSection } from "./outline";
import { isAddressable } from "./outlinepath";
import { daysBefore, nestRecent, QUIET_DAYS, recentOf } from "./recency";

export type ThreadSort = "active" | "largest";

/** The day on screen, the day it is, and the time (open visits count up to it). */
export interface DayAt {
  day: string;
  today: string;
  now: number;
}

export type DayKind = "past" | "today" | "future";
export const kindOf = (day: string, today: string): DayKind =>
  day < today ? "past" : day > today ? "future" : "today";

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
        dayOf(Date.parse(e.createdAt)) === day,
    )
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
}

/** Live, visible direct entries filed into `thread` (excluding deleted and hidden private items). */
export function liveEntryCount(m: Model, thread: Id, hidden?: ReadonlySet<Id>): number {
  const members = m.members(thread);
  if (!hidden?.size) return members.length;
  let n = 0;
  for (const e of members) if (!hidden.has(e.id)) n += 1;
  return n;
}

/** Live, unfinished addressable threads ("threads as such": named, open pursuits, or top-level
 *  containers), sorted by direct live entry count descending, then latest activity descending. */
export function largestThreads(m: Model, areas: Areas, hidden?: ReadonlySet<Id>): Entry[] {
  const counts = new Map<Id, number>();
  const countOf = (id: Id): number => {
    let n = counts.get(id);
    if (n === undefined) counts.set(id, (n = liveEntryCount(m, id, hidden)));
    return n;
  };
  return areas.threads
    .filter((t) => !hidden?.has(t.id) && isAddressable(m, t))
    .sort((a, b) => {
      const diff = countOf(b.id) - countOf(a.id);
      if (diff !== 0) return diff;
      const ax = areas.activity.get(a.id) ?? "";
      const bx = areas.activity.get(b.id) ?? "";
      return ax < bx ? 1 : ax > bx ? -1 : a.id < b.id ? -1 : 1;
    });
}

/** The threads view: in `active` mode, Recent and By area; in `largest` mode, addressable threads
 *  ranked by direct live entry count; followed in both modes by entries in no thread. */
export function threadsTop(
  m: Model,
  at: DayAt,
  areas: Areas,
  opts?: { sort?: ThreadSort; hidden?: ReadonlySet<Id> },
): Top {
  const later = (e: Entry) => waitingUntil(m, e.id, at.day) !== undefined;
  const unfiled = m.unfiled();
  if (opts?.sort === "largest") {
    return {
      sections: [
        { section: "largest", entries: largestThreads(m, areas, opts.hidden), areas },
        { section: "unfiled", entries: unfiled.filter((e) => !later(e)) },
      ],
      waiting: { unfiled: unfiled.filter(later).length },
    };
  }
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

/** Read-only Set/Map constructors for rune derivations without triggering Svelte reactivity lint. */
export const setOf = <T>(xs: Iterable<T> = []): ReadonlySet<T> => new Set(xs);
export const mapOf = <K, V>(xs: Iterable<readonly [K, V]> = []): ReadonlyMap<K, V> => new Map(xs);
