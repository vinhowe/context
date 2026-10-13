// :with <row>: the selected row of the day's plan planned alongside another of that day's rows
// (W10, alongside.ts): indented under it, laid out with it, started with it. It goes right after
// that row and those already with it; only the row it's with keeps a time or a part of the day, so
// its own go. With a run of the plan's rows chosen by V, all of them: :with alone puts them with
// the first. :with alone on one row: on its own again. The rows' names are offered as you type
// (CommandLine.svelte).
import type { DayRow } from "$shared/daytime";
import { exactMatch, fuzzyRank } from "$shared/fuzzy";
import type { Id } from "$shared/model";
import { planFor } from "$shared/plan";
import { leadOf } from "$shared/together";
import { groupsOf, orderAfter } from "./alongside";
import { dayInTime, inTime, type DayInTime } from "./dayplan";
import { isRow } from "./outline";
import * as plan from "./planning";
import { keepSelected, outline } from "./selection.svelte";
import { store } from "./store.svelte";
import { endRange } from "./threadof";
import { flash } from "./ui.svelte";
import { view } from "./view.svelte";

/** The day the keys are about: the one on screen at Today; in a thread, today. */
export const keyDay = (): string => (view.current ? view.today : view.date);

/** The day's rows that can be planned alongside (not breaks, not a task's parts after its first). */
const rowsOf = (t: DayInTime): DayRow[] => t.laid.order.filter((r) => !r.app && r.partOf === undefined);

/** The day's rows' names, as they read (for the command line to offer). */
export function rowNames(): string[] {
  return rowsOf(dayInTime(store.model, keyDay(), Date.now())).map((r) => r.title);
}

/** On the day's plan, and not time for an app. */
const planned = (day: string, id: Id): boolean => {
  const item = store.model.plans.item(day, id);
  return item?.choice === "in" && !item.app;
};

/** The plan's rows a key acts on: a V run of them (two or more), in the order shown; else the one
 *  it was opened on, or the one selected. */
export function chosenRows(day: string, opened?: Id): Id[] {
  const run = outline.rows.flatMap((r) =>
    isRow(r) && outline.range.has(r.key) && r.section === "plan" && planned(day, r.entry.id) ? [r.entry.id] : [],
  );
  if (run.length > 1) return run;
  const r = outline.selRow;
  const id = opened ?? (r?.depth === 0 && r.section === "plan" ? r.entry.id : undefined);
  return id && planned(day, id) ? [id] : [];
}

/** The row :with names: called just that, else the closest; as its group's lead, so groups stay
 *  one deep. */
export function leadNamed(arg: string, besides: readonly Id[], t: DayInTime): DayRow | undefined {
  const rows = rowsOf(t).filter((r) => !besides.includes(r.id));
  const picked = exactMatch(arg, rows, (r) => r.title) ?? fuzzyRank(arg, rows, (r) => r.title)[0];
  const byId = new Map(t.laid.order.map((r) => [r.id, r]));
  return picked && (leadOf(picked, byId) ?? picked);
}

async function alone(entry: Id, day: string): Promise<void> {
  if (!store.model.plans.item(day, entry)?.with) {
    flash("It's on its own already", "warn");
    return;
  }
  await keepSelected(() => plan.alongside([entry], null, day));
  flash("On its own again, u to undo");
}

/** `entries` planned alongside `lead`, right after it and those already with it. */
async function together(entries: readonly Id[], lead: DayRow, day: string, t: DayInTime): Promise<void> {
  const order = orderAfter(
    inTime(planFor(store.model, day), t).map((i) => i.entry),
    entries,
    lead.id,
    groupsOf(t),
  );
  await keepSelected(() => plan.alongside(entries, lead.id, day, order));
  const what = entries.length > 1 ? `${String(entries.length)} rows with` : "With";
  flash(`${what} ${lead.title}, u to undo`);
}

/** :with <row> (a row named, or a run's first), for the rows chosen. */
async function withLead(arg: string, rows: readonly Id[], day: string): Promise<void> {
  const t = dayInTime(store.model, day, Date.now());
  const byId = new Map(t.laid.order.map((r) => [r.id, r]));
  const first = byId.get(rows[0] ?? "");
  const lead = arg.trim() ? leadNamed(arg, rows, t) : first && (leadOf(first, byId) ?? first);
  const entries = rows.filter((id) => id !== lead?.id);
  if (!lead) flash(`No other row today called “${arg}”`, "warn");
  else if (!entries.length) flash(`${lead.title} is with this one already`, "warn");
  else await together(entries, lead, day, t);
}

/** :with <row>, or :with alone (a run: with its first; one row: on its own). */
export async function withCommand(arg: string, opened?: Id): Promise<void> {
  const day = keyDay();
  const rows = chosenRows(day, opened);
  endRange();
  if (day < view.today) flash("That day's over: [[x]] logs what you did", "warn");
  else if (!rows.length)
    flash("[[:with]] plans a row of the day alongside another: select one, or a run with V", "warn");
  else if (!arg.trim() && rows.length === 1) await alone(rows[0] ?? "", day);
  else await withLead(arg, rows, day);
}
