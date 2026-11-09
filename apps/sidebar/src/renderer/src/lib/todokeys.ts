// C: the selected line a to-do, or plain again (todos.ts in shared): a line is plain until it's
// made one, and only then does x tick it. One undo.
import { isTickable } from "$shared/todos";
import type { Id } from "$shared/model";
import { perform } from "./history";
import { keepSelected, outline } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash } from "./ui.svelte";
import { view } from "./view.svelte";

export async function toggleTodo(): Promise<void> {
  const entry = outline.selected?.id;
  if (!entry) return;
  const on = !store.model.todos.has(entry);
  await keepSelected(() => perform(on ? "to-do" : "plain", [{ type: "todo", data: { entry, on } }]));
  flash(on ? "A to-do: [[x]] ticks it, u to undo" : "A plain line again, u to undo");
}

/** At Today, x on a plain line: saying so, as it isn't ticked. */
export function plainHere(entry: Id, day: string): boolean {
  if (view.current || isTickable(store.model, entry, day)) return false;
  flash("A plain line: [[C]] makes it a to-do", "warn");
  return true;
}
