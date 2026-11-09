// The day, the week and the month at the top of Today (docs/intentions.md), each a buffer
// (buffers.ts) that starts empty and is never filled for you. An entry is on the day by a `commit`
// to it (the day's queue is the Plan), on the week or month by being filed in its buffer (made
// with the first thing filed there). A week's aim the phone said (`intend`) is on it too.
//
// Moving is one batch: off where it was, on where it goes. Where it was is the row it's moved from:
// one of the spans, a line offered from yesterday (moving it lets it go there: a `decline`, as dd
// does), or nowhere (a thread's entry, say: it's only put on, and stays in its thread).
import type { Id } from "./events";
import type { Draft, Model } from "./model";
import { bufferFor, bufferOf, isQueued, type Span } from "./buffers";
import { offDayDrafts, onDayDrafts } from "./challenge";
import { weekOf } from "./weeks";

export type { Span } from "./buffers";
/** Where a moved row was: a span, or offered from yesterday. */
export type From = Span | "yesterday";

/** A week's aim the phone said. */
const isAim = (m: Model, entry: Id, day: string): boolean => !!m.weeks.aim(weekOf(day), entry);

/** Is it on that span of the day? */
export function isOn(m: Model, entry: Id, span: Span, day: string): boolean {
  if (span === "day") return m.plans.item(day, entry)?.choice === "in";
  return isQueued(m, entry, span, day) || (span === "week" && isAim(m, entry, day));
}

/** The day it's for, and the moment (a challenge put on today asks tonight; a new buffer's id). */
export interface When {
  day: string;
  now?: Date;
}

/** The facts that put it on a span of the day (none if it's on it already). On the day it's not
 *  waiting for a later one any more, and a challenge asks tonight (challenge.ts). */
export function onDrafts(m: Model, entry: Id, span: Span, { day, now = new Date() }: When): Draft[] {
  if (isOn(m, entry, span, day)) return [];
  if (span !== "day") {
    const { thread, drafts } = bufferFor(m, span, day, now);
    return [...drafts, { type: "file", data: { entry, thread } }];
  }
  const opens = m.plans.waiting.get(entry);
  return [
    { type: "commit", data: { entry, day } },
    ...(opens && opens > day ? [{ type: "schedule" as const, data: { entry, opens: null } }] : []),
    ...onDayDrafts(m, entry, now),
  ];
}

/** The facts that take it off the week's or the month's: out of its buffer, and off the phone's
 *  aims. */
function offQueue(m: Model, entry: Id, span: "week" | "month", day: string): Draft[] {
  const buffer = bufferOf(m, span, day);
  return [
    ...(buffer && isQueued(m, entry, span, day)
      ? [{ type: "unfile" as const, data: { entry, thread: buffer.id } }]
      : []),
    ...(span === "week" && isAim(m, entry, day)
      ? [{ type: "intend" as const, data: { entry, week: weekOf(day), off: true } }]
      : []),
  ];
}

/** The facts that take it off where it was. */
export function offDrafts(m: Model, entry: Id, from: From, day: string): Draft[] {
  if (from === "yesterday") return [{ type: "decline", data: { entry, day } }];
  if (!isOn(m, entry, from, day)) return [];
  if (from !== "day") return offQueue(m, entry, from, day);
  return [{ type: "uncommit", data: { entry, day } }, ...offDayDrafts(m, entry)];
}

/** Moving a row to a span of the day: off where it was (`from`, if anywhere), on `to`. Nothing
 *  when it's moved to where it is. */
export function moveDrafts(m: Model, move: { entry: Id; to: Span; from?: From }, when: When): Draft[] {
  const { entry, to, from } = move;
  if (from === to) return [];
  return [...(from ? offDrafts(m, entry, from, when.day) : []), ...onDrafts(m, entry, to, when)];
}
