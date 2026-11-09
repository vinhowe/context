// How the day's plan reads on screen: the details beside Today's rows, the thread's chip in the
// header, the header's title and progress, the mode line's note and the keys' flashes. Plain
// words from plan.ts's items; days read relative to today (when.ts), lengths of time as
// everywhere else (time.ts).
import type { Asking } from "$shared/due";
import type { DayOutcome } from "$shared/events";
import { dateWords } from "$shared/format";
import { addDays, dayStart, type DayItem, type Suggestion } from "$shared/plan";
import type { Report } from "$shared/report";
import type { Model } from "$shared/model";
import { isTickable } from "$shared/todos";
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
export interface Detail {
  text: string;
  warn?: boolean;
  title?: string;
}

/** How a row in Today's day sections shows the day: its circle (by outcome) and, on the right,
 *  its details; under its title, the day's aim and what was written in it that day. */
export interface RowPlan {
  outcome?: DayOutcome;
  /** Not on the plan (Also): no circle, there's nothing to settle. */
  unplanned?: boolean;
  /** A plain line, not a to-do (todos.ts): no circle, as x doesn't tick it. */
  plain?: boolean;
  details: Detail[];
  aim?: string;
  /** The latest entry written in it that day, and how many more there were. */
  wrote?: { title: string; more: number };
  /** What it runs into (in time, dayplan.ts), each a line of its own, in amber. */
  clashes?: string[];
  /** Planned alongside the row above it (W10, alongside.ts): indented under it. */
  alongside?: boolean;
  /** A challenge (challenge.ts): what was predicted, whether it's asking now, and its answers,
   *  the latest first. */
  challenge?: { predicted: string; asking: boolean; answers: Report[] };
}

/** On the plan: the time, if any, and the limit as it fills. */
export function plannedRow(item: DayItem, spent: number): RowPlan {
  const details: Detail[] = [];
  if (item.at) details.push({ text: item.at });
  if (item.limit) details.push({ text: spentOf(spent, item.limit), warn: over(item, spent) });
  return { outcome: item.outcome, details };
}

/** A day gone by's to-do it never got to. */
export const NOT_DONE = "not done";

/** On a day gone by: as planned, and if it never got an outcome, where it went next. */
export function pastRow(item: DayItem, spent: number, moved: string | undefined, today: string): RowPlan {
  const row = plannedRow(item, spent);
  if (item.outcome) return row;
  return { ...row, details: [...row.details, { text: moved ? `moved to ${dayName(moved, today)}` : NOT_DONE }] };
}

/** Also: time spent in it that day, without a plan. */
export function alsoRow(spent: number): RowPlan {
  return { unplanned: true, details: [{ text: minutes(spent), title: "Time spent in it that day" }] };
}

/** An aim for the week (or the month): how long it's meant to get, and how many of the lines under
 *  it that week are done. Not something to tick: no circle. */
export function aimRow(
  minutes: number | undefined,
  { lines, done }: { lines: number; done: number },
  span: "week" | "month" = "week",
): RowPlan {
  const details: Detail[] = [];
  if (minutes) details.push({ text: duration(minutes * 60_000), title: `Meant for this ${span}, roughly` });
  if (lines) details.push({ text: `${String(done)} of ${String(lines)} done`, title: "Its lines this week" });
  return { unplanned: true, details };
}

/** Left open yesterday: offered, not planned (no circle: c puts it on today). Its heading says
 *  which day. */
export const yesterdayRow: RowPlan = { unplanned: true, details: [] };

/** Suggested: the day it was put off until. */
/** A suggestion among the threads active lately. */
export const latelyRow: RowPlan = {
  // An offer, not something to settle: no circle (c puts it on the plan).
  unplanned: true,
  details: [{ text: "lately", title: "Among your most recently active threads" }],
};

/** Time to start (due.ts): when it's due, in amber once that's gone by. */
export function startingRow(a: Asking, today: string): RowPlan {
  const due = dayName(a.due, today);
  const from = dayName(a.start, today);
  const late = a.due < today;
  return {
    unplanned: true,
    details: [
      {
        text: late ? `was due ${due}` : `due ${due}`,
        title: `Due ${due}, starting ${from}`,
        ...(late ? { warn: true } : {}),
      },
    ],
  };
}

export function suggestedRow(s: Suggestion, today: string): RowPlan {
  const day = dayName(s.opens, today);
  return { details: [{ text: day, title: `Put off until ${day}` }] };
}

/** The header at Today: "2 of 4 done", of its to-dos (none: nothing to say). */
export function progress(m: Model, plan: DayItem[], day: string): string {
  const todos = plan.filter((i) => isTickable(m, i.entry, day));
  return todos.length ? `${todos.filter((i) => i.outcome === "done").length} of ${todos.length} done` : "";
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

/** A commitment's details in words, for c's flash: "1h at 15:00", "45m", "at 9:00", "". */
export function commitWords({ limit, at, part }: CommitArgs): string {
  return [limit ? minutes(limit) : "", at ? `at ${at}` : "", part ? `in the ${part}` : ""].filter(Boolean).join(" ");
}

/** c's flash: "On today's plan, 45m at 15:00: outline the first three sections". */
export function onPlan(day: string, today: string, args: CommitArgs): string {
  const words = commitWords(args);
  const aim = args.aim?.trim();
  return `On ${planOf(day, today)}${words ? `, ${words}` : ""}${aim ? `: ${aim}` : ""}`;
}

/** today, tomorrow and yesterday read as nouns ("today's plan"); other days take "on"/"for". */
const RELATIVE = new Set(["today", "tomorrow", "yesterday"]);

/** A day's plan, in a flash: "today's plan", "tomorrow's plan", "the plan for Tue". */
export function planOf(day: string, today: string): string {
  const name = dayName(day, today);
  return RELATIVE.has(name) ? `${name}'s plan` : `the plan for ${name}`;
}

/** dd on a suggestion: "Not today", "Not tomorrow", "Not on Tue". */
export function notOn(day: string, today: string): string {
  const name = dayName(day, today);
  return RELATIVE.has(name) ? `Not ${name}` : `Not on ${name}`;
}

/** "Sat Oct 3", with the year when it isn't this one ("Thu Oct 1, 2025"). */
export function dateOf(day: string, today: string): string {
  const d = dayStart(day);
  const date = `${dateWords(d, "en-US", { weekday: "short" })} ${dateWords(d, "en-US", { month: "short", day: "numeric" })}`;
  return day.slice(0, 4) === today.slice(0, 4) ? date : `${date}, ${day.slice(0, 4)}`;
}

const NEAR: [number, string][] = [
  [0, "Today"],
  [-1, "Yesterday"],
  [1, "Tomorrow"],
];

/** The header at Today: "Today, Sat Oct 3", "Yesterday, Fri Oct 2", else the date. */
export function dayTitle(day: string, today: string): string {
  const near = NEAR.find(([n]) => addDays(today, n) === day)?.[1];
  return near ? `${near}, ${dateOf(day, today)}` : dateOf(day, today);
}
