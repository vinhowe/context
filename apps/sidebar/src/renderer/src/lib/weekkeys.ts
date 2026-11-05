// The week's aims at Today (weeks.ts in shared): the week's add line writes one, by a thread's name
// if one's called that, else a new thread (so the day's lines can be filed under it with #), with
// a rough length if said ("blog 8h"), as `:today` reads lengths; dd takes one off the week. One
// undo each. They're for the week of the day on screen.
import { newId } from "$shared/ids";
import type { Draft, Id } from "$shared/model";
import { byName } from "$shared/names";
import { parseToday } from "$shared/todayline";
import { dayName } from "$shared/when";
import { weekOf } from "$shared/weeks";
import { perform } from "./history";
import { selectEntry } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash } from "./ui.svelte";
import { view } from "./view.svelte";

/** The week of the day on screen (in a thread: this week). */
const keyWeek = (): string => weekOf(view.current ? view.today : view.date);

/** Which week, in words: this one, or the one starting that Sunday. */
const weekWords = (week: string): string =>
  week === weekOf(view.today) ? "this week" : `the week of ${dayName(week, view.today)}`;

/** The thread an aim is, by its name, or a new one: its id and the facts that make it. */
function aimThread(name: string): { entry: Id; drafts: Draft[] } | { error: string } {
  const found = byName(store.model, name, view.threads);
  if ("several" in found) return { error: `${String(found.several.length)} threads are called “${name}”` };
  if ("one" in found) return { entry: found.one.id, drafts: [] };
  const entry = newId();
  return {
    entry,
    drafts: [
      { type: "create", data: { entry, text: name } },
      { type: "open", data: { entry } },
    ],
  };
}

/** The week's add line: an aim, with a rough length if said. */
export async function aimCommand(line: string): Promise<void> {
  const said = parseToday(line);
  const made = "error" in said ? said : aimThread(said.name);
  if ("error" in made || "error" in said) {
    flash("error" in made ? made.error : "", "warn");
    return;
  }
  const week = keyWeek();
  const minutes = said.limit ? { minutes: said.limit } : {};
  await perform("aim", [...made.drafts, { type: "intend", data: { entry: made.entry, week, ...minutes } }]);
  selectEntry(made.entry);
  flash(`${said.name} on ${weekWords(week)}, u to undo`);
}

/** dd on an aim: off the week. */
export async function offWeek(entry: Id): Promise<void> {
  const week = keyWeek();
  await perform("off the week", [{ type: "intend", data: { entry, week, off: true } }]);
  flash(`Off ${weekWords(week)}, u to undo`);
}
