// :today Breakfast 30m: onto the day's plan in one go, the day on screen at Today (in a thread,
// today). Named as something planned lately or a thread is (plannable.ts; C's finder lists them),
// it's that; otherwise something new instead of writing it (o) and then planning it (c): an entry
// in no thread, or written in a thread, filed there. The Plan's add line (p, PlanAdd.svelte)
// reads each line the same way. With how long, a time or a part of the
// day if said, and `with <row>` after them to plan it alongside one of the day's rows (W10). One
// undo. The words: $shared/todayline.
import { onDayDrafts } from "$shared/challenge";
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
import { moveTo, outline, selectEntry } from "./selection.svelte";
import { store } from "./store.svelte";
import { compose } from "./compose.svelte";
import { flash, focusComposer, ui } from "./ui.svelte";
import { view } from "./view.svelte";
import { keyDay, leadNamed } from "./withkeys";

/** Its plan for the day: as long as said, and a time or a part of the day of its own unless it's
 *  with a row (only that row keeps those). */
function commitOf(entry: Id, day: string, { limit, at, part }: TodayArgs, lead?: Id): Draft {
  const own = lead ? {} : { ...(at ? { at } : {}), ...(part ? { part } : {}) };
  return { type: "commit", data: { entry, day, ...(limit ? { limit } : {}), ...own, ...(lead ? { with: lead } : {}) } };
}

/** A challenge newly on the day is asked about tonight (challenge.ts). */
const asked = (entry: Id, day: string): Draft[] =>
  store.model.plans.item(day, entry)?.choice === "in" ? [] : onDayDrafts(store.model, entry);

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
  // Something new is made first; something known, a challenge, is asked about tonight.
  const [made, after] = known ? [[], asked(known, day)] : [madeIn(entry, said.name), []];
  const drafts: Draft[] = [...made, commitOf(entry, day, said, lead?.id), ...after];
  if (!lead) return { entry, drafts };
  const order = orderAfter(
    inTime(planFor(store.model, day), t).map((i) => i.entry),
    [entry],
    lead.id,
    groupsOf(t),
  );
  return { entry, drafts: [...drafts, { type: "arrange", data: { day, order } }], lead: lead.title };
}

/** Something new: an entry, filed in the thread on screen if there is one. */
function madeIn(entry: Id, text: string): Draft[] {
  const thread = view.current?.id;
  return [
    { type: "create", data: { entry, text } },
    ...(thread ? [{ type: "file" as const, data: { entry, thread } }] : []),
  ];
}

/** p: at Today, the Plan's add line takes the keyboard (PlanAdd.svelte), or on This week (its
 *  heading or an aim), the week's; in a thread, the entry box, saying on today (#today), so what's written is
 *  filed there and on the day. */
export function startAdd(): void {
  if (!view.current) {
    // (Today's rows are drawn as they come into view: the section's end is selected first, so its
    // add line is drawn to take the keyboard.)
    // (On This week, its heading too: an empty week has no aim to be on.)
    const section = outline.rows[outline.selIndex]?.section === "week" ? "week" : "plan";
    const end = outline.rows.findLastIndex((x) => x.section === section);
    if (end >= 0) moveTo(end);
    ui.adding = section === "week" ? "week" : "day";
    return;
  }
  compose.today = true;
  focusComposer();
}

/** :today <words> [length, time, part] [with <row>]; the add line's lines too. */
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
