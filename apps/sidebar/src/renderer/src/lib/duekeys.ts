// :due (docs/due.md): when the row on screen (in a thread: the thread) is due, and how long before
// it you'd start: `:due fri`, `:due oct 20 5d`; `:due none`: not due any more. An item from Canvas
// is taken up first. One undo. The words: $shared/dueline.
import { parseDue, type DueArgs } from "$shared/dueline";
import { titleOf, type Id } from "$shared/model";
import { addDays } from "$shared/plan";
import { dayName } from "$shared/when";
import { ownEntry } from "./canvaskeys";
import { perform } from "./history";
import { keepSelected, outline } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash } from "./ui.svelte";
import { view } from "./view.svelte";

/** Three days before, unless said (due.ts). */
const LEAD = 3;

/** "Due Thu, starting Mon" (a start put off to, with >, says so instead). */
function saying(entry: Id, day: string, lead: number): string {
  const opens = store.model.plans.waiting.get(entry);
  const start = opens ?? addDays(day, -lead);
  const from = start <= view.today ? "time to start" : `starting ${dayName(start, view.today)}`;
  return `Due ${dayName(day, view.today)}, ${from}`;
}

/** What :due's words say, of the entry the row is (taken up first, if from Canvas). */
async function said(arg: string, opened?: Id): Promise<{ entry: Id; due: DueArgs } | { error: string }> {
  const due = parseDue(arg, view.today);
  if ("error" in due) return due;
  const target = opened ?? view.current?.id ?? outline.selected?.id;
  const entry = target ? await ownEntry(target) : undefined;
  return entry ? { entry, due } : { error: "Nothing to say it of: a row, or the thread you're in" };
}

export async function dueCommand(arg: string, opened?: Id): Promise<void> {
  const s = await said(arg, opened);
  if ("error" in s) {
    flash(s.error, "warn");
    return;
  }
  const { entry, due } = s;
  await keepSelected(() => perform("due", [{ type: "due", data: { entry, ...due } }]));
  const words =
    due.day === null ? "not due any more" : saying(entry, due.day, "lead" in due ? (due.lead ?? LEAD) : LEAD);
  flash(`${titleOf(store.model.get(entry))}: ${words}, u to undo`);
}
