// The pedals, as facts (main tells a tap from a hold: main/pedals.ts). F13: a new task on top of
// the one you're in, its color apart from the last few, with focus tracking on (the pedals assume
// it). F16: back to the task under it, the thread you were in when you left it back on screen,
// and its cue said. The current task is shown around the screen (main/border.ts).
import type { PedalAct, TaskShown } from "$shared/ipc";
import { titleOf, type Draft, type Model } from "$shared/model";
import { freshColor } from "$shared/tasks";
import { store } from "./store.svelte";
import { taskColor } from "./taskcolors";
import { flash } from "./ui.svelte";
import { switchTo, view } from "./view.svelte";

/** Chance from the moment of the press, well mixed: as good as random to the eye, and the same
 *  again under the behavior record's clock. */
const pressChance = (): number => (Math.imul(Date.now() % 2 ** 31, 2654435761) >>> 0) / 2 ** 32;

async function newTask(): Promise<void> {
  const m = store.model;
  const drafts: Draft[] = m.tracking ? [] : [{ type: "track", data: { on: true } }];
  drafts.push({ type: "task", data: { color: freshColor(m.tasks, pressChance), from: view.current?.id ?? null } });
  await store.append(drafts);
  flash("New task");
}

/** What you're back to: the task's name if it has one, and the thread and its last line. */
function cueOf(m: Model, thread: string | null): string {
  const name = m.tasks.current?.name;
  const t = thread ? m.get(thread) : undefined;
  const last = t ? m.members(t.id).at(-1) : undefined;
  const where = t ? `${titleOf(t)}${last ? `: ${titleOf(last)}` : ""}` : "";
  const named = name ? titleOf(m.get(name)) : "";
  return `Back to ${[named, where].filter(Boolean).join(", ") || "what you were doing"}`;
}

async function backTask(): Promise<void> {
  const m = store.model;
  const leaving = m.tasks.current;
  if (!leaving) {
    flash("No task to go back to");
    return;
  }
  await store.append([{ type: "back", data: {} }]);
  const to = leaving.from;
  if (to && m.get(to) && to !== view.current?.id) switchTo(to);
  flash(cueOf(m, to));
}

export function onPedal(act: PedalAct): void {
  if (act === "new") void newTask();
  else if (act === "back" || act === "pick") void backTask();
}

/** The current task as the border shows it (null: none under way). */
export function shownTask(m: Model): TaskShown | null {
  const t = m.tasks.current;
  if (!t) return null;
  const name = t.name ? m.get(t.name) : undefined;
  return { color: taskColor(t.color), name: name && !name.deleted ? titleOf(name) : null };
}
