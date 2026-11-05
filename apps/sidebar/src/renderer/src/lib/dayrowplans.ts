// How each row in Today's day sections reads (today.ts lists them): a planned row's times and
// length, filling with focus (dayplan.ts in time), a break as a pause, a row planned alongside
// another, what's carried over, Also, what's suggested and what's time to start; and under a row,
// the day's aim and the latest thing written in it that day.
import { aimText } from "$shared/aim";
import { breakOf } from "$shared/dayrows";
import type { DayRow } from "$shared/daytime";
import { titleOf, type Id, type Model } from "$shared/model";
import type { DayItem } from "$shared/plan";
import { focusMinutes, movedTo, wroteOn } from "$shared/record";
import { linesUnder, weekOf } from "$shared/weeks";
import { leadsOf } from "./alongside";
import { clashesOf, timesOf } from "./dayplan";
import {
  aimRow,
  alsoRow,
  carriedRow,
  latelyRow,
  pastRow,
  plannedRow,
  startingRow,
  suggestedRow,
  type RowPlan,
} from "./plantext";
import type { DayAt, DayParts } from "./today";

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

/** A challenge's prediction, whether it's asking (its reminder's come), and its answers. */
function challengeOf(m: Model, entry: Id, now: number): Pick<RowPlan, "challenge"> {
  const predicted = m.predictions.of(entry);
  const answers = m.reports.of(entry);
  if (!predicted && !answers.length) return {};
  const r = m.reports.reminder(entry);
  return { challenge: { predicted, asking: !!r && Date.parse(r.at) <= now, answers } };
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
  const row = (entry: Id, plan: RowPlan, on = day): [Id, RowPlan] => [
    entry,
    { ...plan, ...linesOf(m, entry, on), ...challengeOf(m, entry, now) },
  ];
  const week = weekOf(day);
  return new Map<Id, RowPlan>([
    // (An aim on the day's plan too reads as the plan's row: it comes after.)
    ...parts.week.map((a): [Id, RowPlan] => [a.entry, aimRow(a.minutes, linesUnder(m, a.entry, week))]),
    ...parts.carried.map((c) => row(c.entry, carriedRow(c, today), c.day)),
    ...[...parts.plan, ...parts.done].map((i) => row(i.entry, planned(i))),
    ...parts.starting.map((a) => row(a.entry, startingRow(a, today))),
    ...parts.canvasStarting.map((r): [Id, RowPlan] => [
      r.entry.id,
      startingRow({ entry: r.entry.id, due: r.due, start: r.start, canvas: true }, today),
    ]),
    ...parts.also.map((a) => row(a.entry, alsoRow(a.minutes))),
    ...parts.suggested.map((s): [Id, RowPlan] => [s.entry, "lately" in s ? latelyRow : suggestedRow(s, today)]),
  ]);
}
