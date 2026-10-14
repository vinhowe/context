// C: the finder, to put something on the day's plan (the day on screen at Today; in a thread,
// today): what's been planned in the last two weeks first, then the threads (plannable.ts). Each
// says what helps choose: the length it last had, the last day it was planned and how that went,
// how many days lately, and its thread (a thread not planned lately says what the finder always
// does). Picking one plans it at that length (c on its row changes it); something new is planned
// as :today's words say ("call the bank 10m").
import type { DayItem } from "$shared/plan";
import type { Entry, Id, Model } from "$shared/model";
import { titleOf } from "$shared/model";
import { addDays } from "$shared/plan";
import { dayName } from "$shared/when";
import { perform } from "./history";
import type { Picker } from "./pickers";
import { plannable } from "./plannable";
import { commitWords, planOf } from "./plantext";
import { selectEntry } from "./selection.svelte";
import { store } from "./store.svelte";
import { todayCommand } from "./todaykeys";
import { flash } from "./ui.svelte";
import { view } from "./view.svelte";
import { keyDay } from "./withkeys";

/** The length (minutes) it had the last time it was planned with one, before `day`. */
function lastLimit(m: Model, entry: Id, day: string): number | undefined {
  let latest: string | undefined;
  let limit: number | undefined;
  for (const [d, item] of m.plans.daysOf(entry))
    if (d < day && item.choice === "in" && item.limit && (latest === undefined || d > latest)) {
      latest = d;
      limit = item.limit;
    }
  return limit;
}

async function plan(entry: Id, day: string): Promise<void> {
  const m = store.model;
  const limit = lastLimit(m, entry, day);
  await perform("plan", [{ type: "commit", data: { entry, day, ...(limit ? { limit } : {}) } }]);
  selectEntry(entry);
  const words = commitWords({ limit });
  flash(`${titleOf(m.get(entry))} on ${planOf(day, view.today)}${words ? `, ${words}` : ""}, u to undo`);
}

/** How it went the last day it was planned. */
const howItWent = (item: DayItem): string => (item.outcome === "done" ? "done" : (item.outcome ?? "not done"));

/** What a row says, for one planned lately: "20m, yesterday, done, 6 days, in Groceries". */
function summary(m: Model, e: Entry, day: string): string | undefined {
  const since = addDays(day, -14);
  const days = [...m.plans.daysOf(e.id)].filter(([d, i]) => d < day && d >= since && i.choice === "in");
  const last = days.reduce<[string, DayItem] | undefined>((a, b) => (!a || b[0] > a[0] ? b : a), undefined);
  if (!last) return undefined;
  const limit = lastLimit(m, e.id, day);
  const thread = [...e.filings.keys()].map((t) => m.get(t)).find((t) => t && !t.deleted);
  return [
    limit ? commitWords({ limit }) : "",
    `${dayName(last[0], view.today)}, ${howItWent(last[1])}`,
    days.length > 1 ? `${String(days.length)} days` : "",
    thread ? `in ${titleOf(thread)}` : "",
  ]
    .filter(Boolean)
    .join(", ");
}

export function planPicker(): Picker {
  const day = keyDay();
  const items = plannable(day);
  const detail = new Map<Id, string>();
  for (const e of items) {
    const said = summary(store.model, e, day);
    if (said) detail.set(e.id, said);
  }
  return {
    items,
    detail,
    prompt: `Put on ${planOf(day, view.today)}…`,
    createLabel: (name) => `New “${name}”, on ${planOf(day, view.today)}`,
    choose: (id) => plan(id, day),
    create: (name) => todayCommand(name),
  };
}

/** C: the finder for the day's plan; not on a day gone by. */
export function openPlan(open: () => void): void {
  if (keyDay() < view.today) flash("That day's over: [[x]] logs what you did", "warn");
  else open();
}
