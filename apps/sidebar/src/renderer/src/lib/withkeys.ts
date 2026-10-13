// :with <row>: the selected row of the day's plan planned alongside another of that day's rows
// (W10, alongside.ts): indented under it, laid out with it, started with it. It goes right after
// that row and those already with it; only the row it's with keeps a time or a part of the day, so
// its own go. :with alone: on its own again. The rows' names are offered as you type
// (CommandLine.svelte).
import type { DayRow } from "$shared/daytime";
import { exactMatch, fuzzyRank } from "$shared/fuzzy";
import type { Id } from "$shared/model";
import { planFor } from "$shared/plan";
import { leadOf } from "$shared/together";
import { groupsOf, orderAfter } from "./alongside";
import { dayInTime, inTime, type DayInTime } from "./dayplan";
import * as plan from "./planning";
import { keepSelected, outline } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash } from "./ui.svelte";
import { view } from "./view.svelte";

/** The day the keys are about: the one on screen at Today; in a thread, today. */
const keyDay = (): string => (view.current ? view.today : view.date);

/** The day's rows that can be planned alongside (not breaks, not a task's parts after its first). */
const rowsOf = (t: DayInTime): DayRow[] => t.laid.order.filter((r) => !r.app && r.partOf === undefined);

/** The day's rows' names, as they read (for the command line to offer). */
export function rowNames(): string[] {
  return rowsOf(dayInTime(store.model, keyDay(), Date.now())).map((r) => r.title);
}

/** The row :with names: called just that, else the closest. */
function named(arg: string, rows: readonly DayRow[]): DayRow | undefined {
  return exactMatch(arg, rows, (r) => r.title) ?? fuzzyRank(arg, rows, (r) => r.title)[0];
}

/** What :with acts on: the row it was opened on, else the plan's row selected. */
function rowFor(opened: Id | undefined, day: string): Id | undefined {
  const r = outline.selRow;
  const id = opened ?? (r?.depth === 0 && r.section === "plan" ? r.entry.id : undefined);
  const item = id ? store.model.plans.item(day, id) : undefined;
  return item?.choice === "in" && !item.app ? id : undefined;
}

async function alone(entry: Id, day: string): Promise<void> {
  if (!store.model.plans.item(day, entry)?.with) {
    flash("It's on its own already", "warn");
    return;
  }
  await keepSelected(() => plan.alongside(entry, null, day));
  flash("On its own again, u to undo");
}

/** Why :with can't act here, if it can't; else the row it acts on. */
function whatFor(opened: Id | undefined, day: string): Id | { refused: string } {
  if (day < view.today) return { refused: "That day's over: [[x]] logs what you did" };
  return rowFor(opened, day) ?? { refused: "[[:with]] plans a row of the day alongside another: select one" };
}

/** The row `arg` names, as its group's lead (groups stay one deep), or why there's none. */
function leadFor(arg: string, entry: Id, t: DayInTime): DayRow | { refused: string } {
  const byId = new Map(t.laid.order.map((r) => [r.id, r]));
  const picked = named(
    arg,
    rowsOf(t).filter((r) => r.id !== entry),
  );
  if (!picked) return { refused: `No other row today called “${arg}”` };
  const lead = leadOf(picked, byId) ?? picked;
  return lead.id === entry ? { refused: `${picked.title} is with this one already` } : lead;
}

/** :with <row>, or :with alone. */
export async function withCommand(arg: string, opened?: Id): Promise<void> {
  const day = keyDay();
  const entry = whatFor(opened, day);
  if (typeof entry !== "string") {
    flash(entry.refused, "warn");
    return;
  }
  if (!arg.trim()) {
    await alone(entry, day);
    return;
  }
  const t = dayInTime(store.model, day, Date.now());
  const lead = leadFor(arg, entry, t);
  if ("refused" in lead) {
    flash(lead.refused, "warn");
    return;
  }
  const order = orderAfter(
    inTime(planFor(store.model, day), t).map((i) => i.entry),
    entry,
    lead.id,
    groupsOf(t),
  );
  await keepSelected(() => plan.alongside(entry, lead.id, day, order));
  flash(`With ${lead.title}, u to undo`);
}
