// The day, the week and the month (docs/day-threads.md), each its buffer thread (buffers.ts),
// empty until something's put there. An entry is on one by being filed in it (the day's: through
// daythreads.ts, so a challenge is asked about and an older build's commit goes too).
//
// Moving is one batch: off where it was, on where it goes. Where it was is the thread it's moved
// from, if that's one of them; from anywhere else (a thread's entry, say) it's only put on, and
// stays where it was too.
import type { Id } from "./events";
import type { Draft, Model } from "./model";
import { bufferFor, isQueued, queuedIn, type Span } from "./buffers";
import { offDay, onDay } from "./daythreads";

export type { Span } from "./buffers";

/** Is it on that span of the day? */
export const isOn = (m: Model, entry: Id, span: Span, day: string): boolean => isQueued(m, entry, span, day);

/** The day it's for, and the moment (a challenge put on a day is asked about that evening; a new
 *  buffer's id). */
export interface When {
  day: string;
  now?: Date;
}

/** The facts that put it on a span of the day (none if it's on it already). */
export function onDrafts(m: Model, entry: Id, span: Span, { day, now = new Date() }: When): Draft[] {
  if (span === "day") return onDay(m, entry, day, now);
  if (isOn(m, entry, span, day)) return [];
  const { thread, drafts } = bufferFor(m, span, day, now);
  return [...drafts, { type: "file", data: { entry, thread } }];
}

/** The facts that take it off where it was. */
function offDrafts(m: Model, entry: Id, from: Span, day: string): Draft[] {
  if (from === "day") return offDay(m, entry, day);
  return queuedIn(m, entry, from, day).map((thread): Draft => ({ type: "unfile", data: { entry, thread } }));
}

/** Moving a row to a span of the day: off where it was (`from`, if anywhere), on `to`. Nothing
 *  when it's moved to where it is. */
export function moveDrafts(m: Model, move: { entry: Id; to: Span; from?: Span }, when: When): Draft[] {
  const { entry, to, from } = move;
  if (from === to) return [];
  return [...(from ? offDrafts(m, entry, from, when.day) : []), ...onDrafts(m, entry, to, when)];
}
