// What the day's tasks are called in Today's log (tasklog.ts): taskwords.ts asks main for the
// windows most in front, so it's worked out here, ahead, whenever the log or the day changes.
import type { Id } from "$shared/model";
import { store } from "./store.svelte";
import { tasksOn } from "./tasklog";
import type { Task } from "$shared/tasks";
import { called, nameOf, whenOf } from "./taskwords";
import { track } from "./track";
import { view } from "./view.svelte";

/** What the day's tasks are called (taskwords.ts: a name, else the window most in front; "": only
 *  when it was, which the mark says anyway). */
export const taskLabels = $state<{ of: Record<Id, string> }>({ of: {} });

/** Called while the app sets up: keeps the labels of the day's tasks up to date. */
export function labelTasks(): void {
  let asked = 0;
  $effect(() => {
    track(store.rev);
    const m = store.model;
    const tasks = tasksOn(m, view.date);
    const n = ++asked;
    void called(m, tasks).then((names) => {
      if (n !== asked) return;
      const label = (t: Task): string => {
        const c = names.get(t.id);
        return nameOf(m, t) ?? (c && c.label !== whenOf(t, c.ms) ? c.label : "");
      };
      taskLabels.of = Object.fromEntries(tasks.map((t) => [t.id, label(t)]));
    });
  });
}
