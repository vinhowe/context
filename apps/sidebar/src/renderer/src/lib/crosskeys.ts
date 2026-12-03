// x on an entry in a thread (not at Today, where x is done for the day): crossed off where it's
// filed, as an item of a list is (Groceries' oat milk got, a read on the reading list read), or not
// any more. Crossed off, it's struck through and gathers under the thread's "N closed" line at its
// top; it stays the entry it was. Undoable.
import { titleOf, type Id } from "$shared/model";
import { perform } from "./history";
import { keepSelected } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash } from "./ui.svelte";
import { view } from "./view.svelte";

/** In a thread, on any bullet inside it (leaf or parent): x crosses it off. */
export function crossesHere(entry: Id): boolean {
  const e = store.model.get(entry);
  return !!view.current && entry !== view.current.id && !!e;
}

async function toggleCross(entry: Id): Promise<void> {
  const e = store.model.get(entry);
  const on = e?.crossed !== true;
  await keepSelected(() => perform(on ? "cross off" : "not crossed off", [{ type: "cross", data: { entry, on } }]));
  flash(`${titleOf(e)}: ${on ? "crossed off" : "not crossed off any more"}`, { toast: true, undo: true });
}

/** Batch x in a thread: mark all crossed off if any aren't, else uncross all. One undo. */
export async function toggleCrossAll(entries: readonly Id[]): Promise<void> {
  if (entries.length === 1 && entries[0]) return toggleCross(entries[0]);
  const ids = [...new Set(entries)].filter(crossesHere);
  if (!ids.length) return;
  const on = ids.some((id) => store.model.get(id)?.crossed !== true);
  await keepSelected(() =>
    perform(
      on ? "cross off" : "not crossed off",
      ids.map((entry) => ({ type: "cross", data: { entry, on } })),
    ),
  );
  flash(`${String(ids.length)} ${on ? "crossed off" : "not crossed off any more"}`, { toast: true, undo: true });
}
