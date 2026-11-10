// :due and :lead (docs/due.md), on the row on screen (in a thread: the thread). :due says when it's
// due, and if you like how long before it you'd start: `:due fri`, `:due oct 20 5d` (a lead said
// before stays unless you say one); `:due none`: not due any more. :lead says only how long before
// you'd start: `:lead 5d`; L opens it on what it is now. One undo each. The words: $shared/dueline.
import { DEFAULT_LEAD, dueOf } from "$shared/due";
import { leadOf, parseDue } from "$shared/dueline";
import type { EventData } from "$shared/events";
import { titleOf, type Id } from "$shared/model";
import { addDays } from "$shared/plan";
import { dayName } from "$shared/when";
import { perform } from "./history";
import { keepSelected, outline } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash, ui } from "./ui.svelte";
import { view } from "./view.svelte";

/** The row the line acts on: the one it was opened on, the thread you're in, or the selected. */
const target = (opened?: Id): Id | undefined => opened ?? view.current?.id ?? outline.selected?.id;

/** "Due Thu, starting Mon" (a start put off to, with >, says so instead), as it is now. */
function saying(entry: Id): string {
  const m = store.model;
  const d = dueOf(m, entry);
  if (!d) return "not due any more";
  const start = m.plans.waiting.get(entry) ?? addDays(d.day, -(d.lead ?? DEFAULT_LEAD));
  const from = start <= view.today ? "time to start" : `starting ${dayName(start, view.today)}`;
  return `due ${dayName(d.day, view.today)}, ${from}`;
}

async function say(entry: Id, data: EventData["due"]): Promise<void> {
  await keepSelected(() => perform("due", [{ type: "due", data }]));
  flash(`${titleOf(store.model.get(entry))}: ${saying(entry)}, u to undo`);
}

export async function dueCommand(arg: string, opened?: Id): Promise<void> {
  const due = parseDue(arg, view.today);
  if ("error" in due) {
    flashing(due.error);
    return;
  }
  const entry = target(opened);
  if (!entry) {
    flashing("Nothing to say it of: a row, or the thread you're in");
    return;
  }
  const before = store.model.dues.get(entry)?.lead;
  const lead = "lead" in due ? due.lead : due.day === null ? undefined : before;
  await say(entry, { entry, day: due.day, ...(lead === undefined ? {} : { lead }) });
}

export async function leadCommand(arg: string, opened?: Id): Promise<void> {
  const lead = leadOf(arg.trim());
  if (lead === undefined) {
    flashing("How long before it's due would you start? 5d, 1w");
    return;
  }
  const entry = target(opened);
  const d = entry ? dueOf(store.model, entry) : undefined;
  if (!entry || !d) {
    flashing("Only something due has a lead: :due fri says when");
    return;
  }
  await say(entry, { entry, day: d.day, lead });
}

/** L: :lead on the row, as it is now (three days unless said). */
export function startLead(): void {
  const id = target();
  const lead = id ? dueOf(store.model, id)?.lead : undefined;
  if (id) ui.overlay = { kind: "command", text: `lead ${String(lead ?? DEFAULT_LEAD)}d`, entry: id };
}

function flashing(words: string): void {
  flash(words, "warn");
}
