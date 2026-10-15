// The task and the sidebar move apart (the user's call, 2026-10-15): the sidebar moves only when
// you move it, so it never jumps under you while you read or write, and looking at a thread never
// changes the task (a pedal, the box, Claude's #name do). Where the task's thread isn't on screen,
// it's offered under the box (compose.svelte.ts); a new task, or its name, offers it again.
import { untrack } from "svelte";
import { threadOf } from "$shared/taskthreads";
import { compose } from "./compose.svelte";
import { store } from "./store.svelte";
import { track } from "./track";

/** The current task and where it is (its thread; none while unnamed), as one key. */
function taskKey(): string {
  const m = store.model;
  const t = m.tasks.current;
  return t ? `${t.id}:${threadOf(m, t)?.id ?? ""}` : "";
}

/** Start watching the task (once the log is loaded); the returned function stops. */
export function watchTask(): () => void {
  return $effect.root(() => {
    let last: string | undefined;
    $effect(() => {
      track(store.rev);
      const key = taskKey();
      untrack(() => {
        if (last !== undefined && key !== last) compose.offTask = false;
        last = key;
      });
    });
  });
}
