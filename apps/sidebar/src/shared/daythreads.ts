// Day threads (docs/day-threads.md): a day is its buffer thread (buffers.ts; two made at once, on
// two devices, are both the day's), and a line is on a day by being filed in it, in its order.
// Crossing off stays the entry's own; what happened on a day is the day's (`mark`, plan.ts
// outcomes): done that day, while it's on that day. A challenge is asked about the evening of the
// earliest day from today on whose thread holds it, not done there (put on, taken off and answered
// move it). From DAY_THREADS_FROM on, both devices read a
// day this way (before it, nothing here writes); a line an older build committed to such a day is
// filed into its thread once, and taken off, its commit goes too. The phone keeps the same rules,
// held to daythreads.cases.json.
import { bufferFor, queueOf, queuedIn } from "./buffers";
import { isChallenge } from "./challenge";
import type { Id } from "./events";
import type { Draft, Entry, Model } from "./model";
import { dayOf } from "./plan";
import { askOn, type Answer } from "./report";

/** The first day that's its thread: agreed with the phone, so both read every day alike. */
const DAY_THREADS_FROM = "2026-11-15";

/** A day's lines: its thread's entries, in its order (none before DAY_THREADS_FROM). */
export const linesOn = (m: Model, day: string): readonly Entry[] =>
  day >= DAY_THREADS_FROM ? queueOf(m, "day", day) : [];

/** The days whose threads it's filed in. */
export function daysOf(m: Model, entry: Id): string[] {
  const e = m.get(entry);
  if (!e) return [];
  return [...e.filings.keys()].flatMap((t) => {
    const day = m.buffers.dayOf(t);
    return day && day >= DAY_THREADS_FROM && !m.get(t)?.deleted ? [day] : [];
  });
}

export const isOnDay = (m: Model, entry: Id, day: string): boolean => daysOf(m, entry).includes(day);

/** Done that day: marked so while it's on that day's thread (before the switch: the plan's
 *  outcome, as it was). */
export function doneOn(m: Model, entry: Id, day: string): boolean {
  if (day < DAY_THREADS_FROM) return m.plans.item(day, entry)?.outcome === "done";
  return m.plans.outcomeOn(day, entry) === "done" && isOnDay(m, entry, day);
}

/** Every day it was done on (doneOn). */
export const doneDays = (m: Model, entry: Id): string[] => {
  const before = [...m.plans.daysOf(entry)].filter(([d, i]) => d < DAY_THREADS_FROM && i.outcome === "done");
  const after = m.plans.markedDone(entry).filter((d) => d >= DAY_THREADS_FROM && isOnDay(m, entry, d));
  return [...before.map(([d]) => d), ...after];
};

/** The facts putting it on that day (its thread made first if need be), and a challenge asked about
 *  tonight; none if it's on it already. */
export function onDay(m: Model, entry: Id, day: string, now = new Date()): Draft[] {
  if (day < DAY_THREADS_FROM || isOnDay(m, entry, day)) return [];
  const { thread, drafts } = bufferFor(m, "day", day, now);
  return [...drafts, { type: "file", data: { entry, thread } }, ...remindDrafts(m, entry, now, { add: day })];
}

/** The facts taking it off that day, and a challenge's reminder with it; an older build's commit to
 *  that day goes too, so it isn't filed again (filingCommits). */
export function offDay(m: Model, entry: Id, day: string, now = new Date()): Draft[] {
  const ts = day >= DAY_THREADS_FROM ? queuedIn(m, entry, "day", day) : [];
  if (!ts.length) return [];
  const committed = m.plans.item(day, entry)?.choice === "in" && !m.plans.item(day, entry)?.habit;
  return [
    ...ts.map((thread): Draft => ({ type: "unfile", data: { entry, thread } })),
    ...(committed ? [{ type: "uncommit", data: { entry, day } } as Draft] : []),
    ...remindDrafts(m, entry, now, { except: day }),
  ];
}

/** Done that day, or not done after all (nothing before the switch). */
export function doneDrafts(m: Model, entry: Id, day: string, done: boolean): Draft[] {
  if (day < DAY_THREADS_FROM || doneOn(m, entry, day) === done) return [];
  return [{ type: "mark", data: { entry, day, outcome: done ? "done" : null } }];
}

/** The day a challenge's answer is for: the latest day on or before today whose thread holds it and
 *  hasn't marked it done (yesterday's, when last night's ask is answered this morning); else today. */
export function answerDay(m: Model, entry: Id, today: string): string {
  const open = daysOf(m, entry).filter((d) => d <= today && !doneOn(m, entry, d));
  return open.sort().at(-1) ?? today;
}

/** A line an older build committed to a day from DAY_THREADS_FROM on (not a habit), filed into
 *  that day's thread once, by whichever device sees it first. One batch for all of them. */
export function filingCommits(m: Model, now = new Date()): Draft[] {
  const out: Draft[] = [];
  const made = new Map<string, Id>();
  for (const [day, items] of m.plans.days) {
    if (day < DAY_THREADS_FROM) continue;
    for (const item of items.values()) {
      if (item.choice !== "in" || item.habit || item.app || isOnDay(m, item.entry, day)) continue;
      const known = made.get(day);
      const { thread, drafts } = known ? { thread: known, drafts: [] } : bufferFor(m, "day", day, now);
      made.set(day, thread);
      out.push(...drafts, { type: "file", data: { entry: item.entry, thread } });
    }
  }
  return out;
}

/** Answering for its day (answerDay): how it went, against the prediction if said. A challenge was
 *  tried, so it's on that day's thread (filed there if it wasn't) and done that day, and it's asked
 *  about next on the next day it's open; anything else asked about is only answered. One batch. */
export function answerDrafts(m: Model, answer: Answer, now = new Date()): Draft[] {
  const { entry, day } = answer;
  const report: Draft = { type: "report", data: answer };
  if (!isChallenge(m, entry)) return [report, ...(m.reports.reminder(entry) ? [unremind(entry)] : [])];
  const filed = onDay(m, entry, day, now).filter((d) => d.type !== "remind");
  const asks = remindDrafts(m, entry, now, { except: day });
  return [report, ...filed, ...doneDrafts(m, entry, day, true), ...asks];
}

const unremind = (entry: Id): Draft => ({ type: "remind", data: { entry, at: null } });

/** A challenge's reminder: the evening of the earliest day from today on whose thread holds it and
 *  hasn't marked it done (with `add` put on, `except` taken off or answered). Moved there if it's
 *  set for another day; gone if there's no such day; as it is if it's set for that day already. */
function remindDrafts(m: Model, entry: Id, now: Date, change: { add?: string; except?: string }): Draft[] {
  if (!isChallenge(m, entry)) return [];
  const today = dayOf(now);
  const open = daysOf(m, entry).filter((d) => d >= today && d !== change.except && !doneOn(m, entry, d));
  const first = [...open, ...(change.add ? [change.add] : [])].sort()[0];
  const r = m.reports.reminder(entry);
  const toCome = r && Date.parse(r.at) > now.getTime() ? r : undefined;
  if (!first) return r ? [unremind(entry)] : [];
  if (toCome && dayOf(new Date(toCome.at)) === first) return [];
  return [{ type: "remind", data: { entry, at: askOn(first, now).toISOString() } }];
}
