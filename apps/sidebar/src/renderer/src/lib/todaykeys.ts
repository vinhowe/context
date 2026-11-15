// :today <name>: onto today's thread in one go (docs/day-threads.md). Named as something put on a
// day lately or a thread is (plannable.ts), it's that, filed there as itself; otherwise something
// new, written in the thread you're in (and filed there too) or in no thread. One undo.
import { onDay } from "$shared/daythreads";
import { byName } from "$shared/names";
import { newId } from "$shared/ids";
import type { Draft, Id } from "$shared/model";
import { perform } from "./history";
import { plannable } from "./plannable";
import { selectEntry } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash } from "./ui.svelte";
import { view } from "./view.svelte";

/** Something new: an entry, filed in the thread you're in if you're in one. */
function madeIn(entry: Id, text: string): Draft[] {
  const thread = view.inThread?.id;
  return [
    { type: "create", data: { entry, text } },
    ...(thread ? [{ type: "file" as const, data: { entry, thread } }] : []),
  ];
}

export async function todayCommand(arg: string): Promise<void> {
  const name = arg.trim();
  if (!name) {
    flash("usage: :today <what>", "warn");
    return;
  }
  const found = byName(store.model, name, plannable(view.today));
  if ("several" in found) {
    flash(`${String(found.several.length)} are called “${name}”`, "warn");
    return;
  }
  const known = "one" in found ? found.one.id : undefined;
  const entry = known ?? newId();
  const made = known ? [] : madeIn(entry, name);
  // (Made in this batch, the new entry isn't in the model yet: onDay files it all the same.)
  await perform("today", [...made, ...onDay(store.model, entry, view.today)]);
  selectEntry(entry);
  flash(`${name}: on today, u to undo`);
}
