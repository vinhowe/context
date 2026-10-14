// Coming up, at Today (docs/canvas.md): what Canvas says is due in the next two weeks, a line per
// course ("CS 401", "12 in 2 weeks", "next Thu (4)") that opens like a fold onto its items, each
// with when it's due. An item you haven't acted on is Canvas's, not yours: it has no entry, so one
// stands in (never stored); one you've taken up is your entry, showing where it is in your days.
// Your rows from Canvas say when they're due wherever they show, in amber once your plan no longer
// fits (due.ts pastDue).
import { comingUp, courseShort, LEAD_DAYS, type CanvasItem, type Coming } from "$shared/canvas";
import { pastDue } from "$shared/due";
import type { Entry, Id, Model } from "$shared/model";
import { dayOf, waitingUntil } from "$shared/plan";
import { dayName } from "$shared/when";
import type { Held, TopSection } from "./outline";
import type { Detail, RowPlan } from "./plantext";

const STANDS = "canvas:";
/** A course's line, or an item not taken up yet: what its row stands in for. */
export const standingFor = (id: Id): string | undefined =>
  id.startsWith(STANDS) ? id.slice(STANDS.length) : undefined;
export const courseItem = (course: string): string => `course-${course}`;

function standIn(item: string, text: string, at: string): Entry {
  return {
    id: `${STANDS}${item}`,
    text,
    attachments: [],
    createdAt: at,
    createdBy: "canvas",
    versions: 0,
    filings: new Map(),
    members: new Set(),
    state: "none",
    activeAt: at,
  };
}

const rowOf = (m: Model, i: CanvasItem): Entry =>
  m.canvas.entryOf(m, i.item) ?? standIn(i.item, i.title, i.due ?? new Date(0).toISOString());

const dueOn = (i: CanvasItem): string => dayOf(Date.parse(i.due ?? ""));

/** Coming up: each course's line, and what its fold holds. */
export function comingSection(m: Model, today: string): TopSection {
  const holds = new Map<Id, Held>();
  const entries = comingUp(m, today).flatMap((c) => {
    const first = c.items[0];
    if (!first) return [];
    const line = standIn(courseItem(c.course), courseShort(first), first.due ?? "");
    const context = m.canvas.entryOf(m, courseItem(c.course))?.id ?? null;
    holds.set(line.id, { rows: c.items.map((i) => rowOf(m, i)), context });
    return [line];
  });
  return { section: "coming", entries, holds };
}

/** A course's line: how much is coming, and the next day something is due (and how many then). */
function linePlan(c: Coming, today: string): RowPlan {
  const next = c.items[0] ? dueOn(c.items[0]) : today;
  const then = c.items.filter((i) => dueOn(i) === next).length;
  const when = `next due ${dayName(next, today)}${then > 1 ? ` (${String(then)})` : ""}`;
  return {
    unplanned: true,
    details: [{ text: `${String(c.items.length)} in ${String(LEAD_DAYS / 7)} weeks` }, { text: when }],
  };
}

/** When it's due, in amber if your plan for it no longer fits. */
function dueDetail(m: Model, i: CanvasItem, entry: Id | undefined, today: string): Detail {
  const late = entry ? pastDue(m, entry, today) : undefined;
  const time = i.due ? new Date(i.due).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : "";
  return {
    text: `due ${dayName(dueOn(i), today)}`,
    title: `Due on Canvas ${time}`.trim(),
    ...(late ? { warn: true } : {}),
  };
}

/** Where a taken-up item is in your days: planned for one, or put off until one. */
function whereIn(m: Model, entry: Id, today: string): Detail[] {
  const planned = [...m.plans.daysOf(entry)]
    .filter(([day, i]) => day >= today && i.choice === "in" && !i.outcome)
    .map(([day]) => day)
    .sort()[0];
  if (planned) return [{ text: `planned ${dayName(planned, today)}` }];
  const until = waitingUntil(m, entry, today);
  return until ? [{ text: `from ${dayName(until, today)}` }] : [];
}

/** How Coming up's rows read: each course's line, and each item in it. */
export function comingPlans(m: Model, today: string): Map<Id, RowPlan> {
  const out = new Map<Id, RowPlan>();
  for (const c of comingUp(m, today)) {
    out.set(`${STANDS}${courseItem(c.course)}`, linePlan(c, today));
    for (const i of c.items) {
      const row = rowOf(m, i);
      const entry = standingFor(row.id) === undefined ? row.id : undefined;
      const where = entry ? whereIn(m, entry, today) : [];
      out.set(row.id, { unplanned: true, details: [...where, dueDetail(m, i, entry, today)] });
    }
  }
  return out;
}

/** The day's rows that you took up from Canvas also say when they're due (until they're done). */
export function withDue(m: Model, plans: Map<Id, RowPlan>, today: string): Map<Id, RowPlan> {
  for (const [id, plan] of plans) {
    const i = m.canvas.itemOf(id);
    if (i?.due && !i.submitted && !i.gone && plan.outcome !== "done")
      plans.set(id, { ...plan, details: [...plan.details, dueDetail(m, i, id, today)] });
  }
  return plans;
}
