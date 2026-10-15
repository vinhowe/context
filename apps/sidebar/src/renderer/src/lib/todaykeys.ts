// :today Breakfast 30m: onto the day's plan in one go, the day on screen at Today (in a thread,
// today). Named as something planned lately or a thread is (plannable.ts; C's finder lists them),
// it's that; otherwise something new, an entry in no thread, instead of writing it (o) and
// then planning it (c). With how long, a time or a part of the day if said, and `with <row>` after
// them to plan it alongside one of the day's rows (W10). One undo. The words: $shared/todayline.
import { byName } from "$shared/names";
import { newId } from "$shared/ids";
import type { Draft, Id } from "$shared/model";
import { planFor } from "$shared/plan";
import { parseToday, type TodayArgs } from "$shared/todayline";
import { groupsOf, orderAfter } from "./alongside";
import { dayInTime, inTime } from "./dayplan";
import { perform } from "./history";
import { plannable } from "./plannable";
import { commitWords, planOf } from "./plantext";
import { selectEntry } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash } from "./ui.svelte";
import { view } from "./view.svelte";
import { keyDay, leadNamed } from "./withkeys";

/** Its plan for the day: as long as said, and a time or a part of the day of its own unless it's
 *  with a row (only that row keeps those). */
function commitOf(entry: Id, day: string, { limit, at, part }: TodayArgs, lead?: Id): Draft {
  const own = lead ? {} : { ...(at ? { at } : {}), ...(part ? { part } : {}) };
  return { type: "commit", data: { entry, day, ...(limit ? { limit } : {}), ...own, ...(lead ? { with: lead } : {}) } };
}

/** The facts for `said` on `day`: the entry, its plan, and (with a row) the day's order with it
 *  beside that row; or why not. */
function factsFor(said: TodayArgs, day: string): { entry: Id; drafts: Draft[]; lead?: string } | { error: string } {
  const found = byName(store.model, said.name, plannable(day, { onDay: true }).entries);
  if ("several" in found) return { error: `${String(found.several.length)} are called “${said.name}”: C to pick one` };
  const known = "one" in found ? found.one.id : undefined;
  const entry = known ?? newId();
  const t = dayInTime(store.model, day, Date.now());
  const lead = said.with === undefined ? undefined : leadNamed(said.with, [], t);
  if (said.with !== undefined && !lead) return { error: `No row today called “${said.with}”` };
  const made: Draft[] = known ? [] : [{ type: "create", data: { entry, text: said.name } }];
  const drafts: Draft[] = [...made, commitOf(entry, day, said, lead?.id)];
  if (!lead) return { entry, drafts };
  const order = orderAfter(
    inTime(planFor(store.model, day), t).map((i) => i.entry),
    [entry],
    lead.id,
    groupsOf(t),
  );
  return { entry, drafts: [...drafts, { type: "arrange", data: { day, order } }], lead: lead.title };
}

/** :today <words> [length, time, part] [with <row>]. */
export async function todayCommand(arg: string): Promise<void> {
  const day = keyDay();
  const said = parseToday(arg);
  if (day < view.today) {
    flash("That day's over: [[x]] logs what you did", "warn");
    return;
  }
  const made = "error" in said ? said : factsFor(said, day);
  if ("error" in made || "error" in said) {
    flash("error" in made ? made.error : "", "warn");
    return;
  }
  await perform("today", made.drafts);
  selectEntry(made.entry);
  const words = commitWords(made.lead ? { ...said, at: undefined, part: undefined } : said);
  const alongside = made.lead ? `, with ${made.lead}` : "";
  flash(`${said.name} on ${planOf(day, view.today)}${words ? `, ${words}` : ""}${alongside}, u to undo`);
}
