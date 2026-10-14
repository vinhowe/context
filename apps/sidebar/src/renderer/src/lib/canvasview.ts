// Canvas's items as rows (docs/canvas.md, docs/due.md): an item you haven't acted on is Canvas's,
// not yours: it has no entry, so one stands in (never stored), in C's finder and under Time to
// start; one you've taken up is your entry. Your rows from Canvas say when they're due wherever
// they show, in amber once your plan no longer fits (due.ts pastDue).
import type { CanvasItem } from "$shared/canvas";
import { pastDue } from "$shared/due";
import type { Entry, Id, Model } from "$shared/model";
import { dayOf } from "$shared/plan";
import { dayName } from "$shared/when";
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

/** An item as a row: your entry for it, or one standing in. */
export const canvasRow = (m: Model, i: CanvasItem): Entry =>
  m.canvas.entryOf(m, i.item) ?? standIn(i.item, i.title, i.due ?? new Date(0).toISOString());

const dueOn = (i: CanvasItem): string => dayOf(Date.parse(i.due ?? ""));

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

/** The day's rows that you took up from Canvas also say when they're due (until they're done). */
export function withDue(m: Model, plans: Map<Id, RowPlan>, today: string): Map<Id, RowPlan> {
  for (const [id, plan] of plans) {
    const i = m.canvas.itemOf(id);
    // (Time to start says when it's due already.)
    const says = plan.details.some((d) => /^(was )?due /.test(d.text));
    if (i?.due && !i.submitted && !i.gone && plan.outcome !== "done" && !says)
      plans.set(id, { ...plan, details: [...plan.details, dueDetail(m, i, id, today)] });
  }
  return plans;
}
