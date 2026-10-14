// C: the finder, to put something on the day's plan (the day on screen at Today; in a thread,
// today), in plannable.ts's order: what needs a start, what's due soon, what's up today, what's
// been planned lately, what's unsorted, then the threads. Each says what helps choose: why it's
// there, and for what's been planned, the length it last had, the last day and how that went, how
// many days lately, and its thread. Picking one plans it at that length (c on its row changes it;
// from Canvas, taken up first); ⌥↵ on something due opens :lead on it, to set its start; something
// new is planned as :today's words say ("call the bank 10m").
import type { DayItem } from "$shared/plan";
import type { Entry, Id, Model } from "$shared/model";
import { titleOf } from "$shared/model";
import { addDays } from "$shared/plan";
import { DEFAULT_LEAD } from "$shared/due";
import { dayName } from "$shared/when";
import { ownEntry } from "./canvaskeys";
import { keepOut } from "./openkeys";
import { perform } from "./history";
import type { Picker } from "./pickers";
import { plannable } from "./plannable";
import { commitWords, planOf } from "./plantext";
import { selectEntry } from "./selection.svelte";
import { store } from "./store.svelte";
import { todayCommand } from "./todaykeys";
import { flash, ui } from "./ui.svelte";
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

/** ⌥↵ on something due: :lead on it, to say how long before it you'd start. */
function setStart(id: Id, due: string | undefined): void {
  if (due) ui.overlay = { kind: "command", text: `lead ${String(DEFAULT_LEAD)}d`, entry: id };
  else flash("Only something due has a start to set", "warn");
}

export function planPicker(): Picker {
  const day = keyDay();
  const pool = plannable(day);
  const detail = new Map<Id, string>();
  for (const e of pool.entries) {
    const said = [pool.why.get(e.id), summary(store.model, e, day)].filter(Boolean).join(", ");
    if (said) detail.set(e.id, said);
  }
  return {
    items: pool.entries,
    detail,
    prompt: `Put on ${planOf(day, view.today)}…`,
    createLabel: (name) => `New “${name}”, on ${planOf(day, view.today)}`,
    choose: async (id) => {
      const entry = await ownEntry(id);
      if (entry) await plan(entry, day);
    },
    create: (name) => todayCommand(name),
    drop: { hint: "keeps it out of planning", run: keepOut },
    alt: {
      hint: "how long before it's due you'd start",
      run: (id) => {
        setStart(id, pool.due.get(id));
        return Promise.resolve();
      },
    },
  };
}

/** C: the finder for the day's plan; not on a day gone by. */
export function openPlan(open: () => void): void {
  if (keyDay() < view.today) flash("That day's over: [[x]] logs what you did", "warn");
  else open();
}
