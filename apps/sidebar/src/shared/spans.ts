// The three spans at the top of Today (docs/intentions.md; the user, 2026-11-08: "I need, basically,
// buffers … a week buffer and a month buffer and a day buffer. These shouldn't have anything by
// default. It should be super easy to move things between them"): the day, its week and its
// month, each a list that starts empty and is never filled for you. An entry is on the day by a
// `commit` to it, on the week or month by an `intend` for it.
//
// Moving is one batch: off where it was, on where it goes. Where it was is the row it's moved from:
// one of the spans, a line offered from yesterday (moving it lets it go there: a `decline`, as dd
// does), or nowhere (a thread's entry, say: it's only put on).
import type { Id } from "./events";
import type { Draft, Model } from "./model";
import { offDayDrafts, onDayDrafts } from "./challenge";
import { monthOf, weekOf } from "./weeks";

export type Span = "day" | "week" | "month";
/** Where a moved row was: a span, or offered from yesterday. */
export type From = Span | "yesterday";

/** The week's or the month's key, for a day. */
const keyFor = (span: "week" | "month", day: string) =>
  span === "week" ? { week: weekOf(day) } : { month: monthOf(day) };

/** Is it on that span of the day? */
export function isOn(m: Model, entry: Id, span: Span, day: string): boolean {
  if (span === "day") return m.plans.item(day, entry)?.choice === "in";
  return !!m.weeks.aim(span === "week" ? weekOf(day) : monthOf(day), entry);
}

/** The day it's for, and the moment (a challenge put on today asks tonight). */
export interface When {
  day: string;
  now?: Date;
}

/** The facts that put it on a span of the day (none if it's on it already). On the day it's not
 *  waiting for a later one any more, and a challenge asks tonight (challenge.ts). */
export function onDrafts(m: Model, entry: Id, span: Span, { day, now = new Date() }: When): Draft[] {
  if (isOn(m, entry, span, day)) return [];
  if (span !== "day") return [{ type: "intend", data: { entry, ...keyFor(span, day) } }];
  const opens = m.plans.waiting.get(entry);
  return [
    { type: "commit", data: { entry, day } },
    ...(opens && opens > day ? [{ type: "schedule" as const, data: { entry, opens: null } }] : []),
    ...onDayDrafts(m, entry, now),
  ];
}

/** The facts that take it off where it was. */
export function offDrafts(m: Model, entry: Id, from: From, day: string): Draft[] {
  if (from === "yesterday") return [{ type: "decline", data: { entry, day } }];
  if (!isOn(m, entry, from, day)) return [];
  if (from !== "day") return [{ type: "intend", data: { entry, ...keyFor(from, day), off: true } }];
  return [{ type: "uncommit", data: { entry, day } }, ...offDayDrafts(m, entry)];
}

/** Moving a row to a span of the day: off where it was (`from`, if anywhere), on `to`. Nothing
 *  when it's moved to where it is. */
export function moveDrafts(m: Model, move: { entry: Id; to: Span; from?: From }, when: When): Draft[] {
  const { entry, to, from } = move;
  if (from === to) return [];
  return [...(from ? offDrafts(m, entry, from, when.day) : []), ...onDrafts(m, entry, to, when)];
}
