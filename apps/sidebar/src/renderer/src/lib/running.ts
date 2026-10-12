// What's running today (started here or on the phone, $shared/working.ts), for the strip under the
// header: each with when it started this time, when it would end, and how far past what was said
// it's run.
import type { Id, Model } from "$shared/model";
import { isRunning, overOf } from "$shared/working";
import { dayInTime } from "./dayplan";

export interface Running {
  entry: Id;
  title: string;
  /** Minutes of the day: when it started this time, and when it would end. */
  from: number;
  end: number;
  /** How far past what was said of it it's run. */
  over: number;
  /** Something to count against (a length, or what's left said): otherwise it's only running. */
  counted: boolean;
  now: number;
}

export function runningOn(m: Model, today: string, nowMs: number): Running[] {
  const t = dayInTime(m, today, nowMs);
  return t.laid.order
    .filter((r) => isRunning(r, t.now))
    .map((r) => ({
      entry: r.id,
      title: r.title,
      from: r.ran?.at(-1)?.from ?? t.now,
      end: t.laid.slots.get(r.id)?.end ?? t.now,
      over: overOf(r, t.credit),
      counted: r.length > 0 || r.estimate !== undefined,
      now: t.now,
    }));
}
