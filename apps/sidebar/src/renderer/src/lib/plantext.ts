// How the day's plan reads on screen: the details beside Today's rows, the thread's chip in the
// header, the header's progress, the mode line's note and c's flash. Plain words from plan.ts's
// items; days read relative to today (when.ts), lengths of time as everywhere else (time.ts).
import type { DayOutcome } from "$shared/events";
import type { Carried, DayItem, Suggestion } from "$shared/plan";
import { dayName, type CommitArgs } from "$shared/when";
import { duration } from "./time";

const minutes = (n: number): string => duration(n * 60_000);
const inMinutes = /^\d+m$/;

/** Time spent against a limit: just the limit while nothing's spent, then "25 of 45m" (the unit
 *  said once when both are in minutes), "25m of 1h". */
export function spentOf(spent: number, limit: number): string {
  const of = minutes(limit);
  if (spent <= 0) return of;
  const used = minutes(spent);
  return inMinutes.test(used) && inMinutes.test(of) ? `${used.slice(0, -1)} of ${of}` : `${used} of ${of}`;
}

/** Its limit is spent and it isn't done. */
const over = (item: DayItem, spent: number): boolean =>
  item.limit !== undefined && spent >= item.limit && item.outcome !== "done";

/** One piece of a row's details: some text, amber when it's a warning, maybe a hover title. */
interface Detail {
  text: string;
  warn?: boolean;
  title?: string;
}

/** How a row in Today's day sections shows the day: its circle (by outcome) and, on the right,
 *  its details. */
export interface RowPlan {
  outcome?: DayOutcome;
  details: Detail[];
}

/** On the plan: the time, if any, and the limit as it fills. */
export function plannedRow(item: DayItem, spent: number): RowPlan {
  const details: Detail[] = [];
  if (item.at) details.push({ text: item.at });
  if (item.limit) details.push({ text: spentOf(spent, item.limit), warn: over(item, spent) });
  return { outcome: item.outcome, details };
}

/** Carried over: the day it was planned for. */
export function carriedRow(c: Carried, today: string): RowPlan {
  const day = dayName(c.day, today);
  return { outcome: c.outcome, details: [{ text: day, title: `Planned for ${day}` }] };
}

/** Suggested: the day it was put off until. */
export function suggestedRow(s: Suggestion, today: string): RowPlan {
  const day = dayName(s.opens, today);
  return { details: [{ text: day, title: `Put off until ${day}` }] };
}

/** The header at Today: "2 of 4 done". */
export function progress(plan: DayItem[]): string {
  return `${plan.filter((i) => i.outcome === "done").length} of ${plan.length} done`;
}

/** The chip on a thread's header. */
export interface Chip {
  text: string;
  outcome?: DayOutcome;
  warn: boolean;
}

/** A thread on today's plan: "today", "today at 15:00, 25 of 60m", "done today". */
export function todayChip(item: DayItem, spent: number): Chip {
  if (item.outcome) return { text: `${item.outcome} today`, outcome: item.outcome, warn: false };
  const at = item.at ? ` at ${item.at}` : "";
  const limit = item.limit ? `, ${spentOf(spent, item.limit)}` : "";
  return { text: `today${at}${limit}`, warn: over(item, spent) };
}

/** The mode line's note while you're in a thread past its limit. */
export function pastLimit(limit: number, title: string): string {
  return `Past your ${minutes(limit)} on ${title}`;
}

/** A commitment's details in words, for c's flash: "1h at 15:00", "45m", "at 9:00", "". */
export function commitWords({ limit, at }: CommitArgs): string {
  return [limit ? minutes(limit) : "", at ? `at ${at}` : ""].filter(Boolean).join(" ");
}
