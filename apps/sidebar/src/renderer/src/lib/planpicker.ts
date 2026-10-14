// C: the finder, to put something on the day's plan (the day on screen at Today; in a thread,
// today): what's been planned in the last two weeks first, then the threads (plannable.ts), each
// with the length it last had. Picking one plans it at that length (c on its row changes it);
// something new is planned as :today's words say ("call the bank 10m").
import type { Id, Model } from "$shared/model";
import { titleOf } from "$shared/model";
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

export function planPicker(): Picker {
  const day = keyDay();
  const items = plannable(day);
  const tags = new Map<Id, string>();
  for (const e of items) {
    const limit = lastLimit(store.model, e.id, day);
    if (limit) tags.set(e.id, commitWords({ limit }));
  }
  return {
    items,
    tags,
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
