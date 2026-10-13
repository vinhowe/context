// The task and where you are are one thing, kept so both ways. The sidebar follows the task: when
// the current task changes (a pedal, a name, back to an earlier one), it goes to the task's
// thread, or to Today while the task has no name (what you write there names it:
// compose.svelte.ts). Out of tasks, it stays. While you're using the sidebar it waits, and catches
// up when you leave it, so nothing moves under your hands. And the task follows focus: every focus
// (going into a thread with focus tracking on, Claude's hook, ⌥Tab, t) is starting there, so the
// task becomes that thread's (pedals.ts: taskFor), as a pedal would make it; with tracking off,
// looking is only looking. Going to Today doesn't end the task (an unnamed one goes there). Each
// thread keeps its own draft (drafts.ts), so moving never takes words with it.
import { untrack } from "svelte";
import type { Id } from "$shared/model";
import { compose } from "./compose.svelte";
import { store } from "./store.svelte";
import { threadOf } from "./taskthreads";
import { taskFor } from "./pedals";
import { track } from "./track";
import { ui } from "./ui.svelte";
import { leave, switchTo, view } from "./view.svelte";

/** Where the task is: its thread, or Today (null) while it's unnamed. */
type Place = Id | null;

/** A task begun by a name is said in two steps (the task, then its name): it isn't taken for
 *  unnamed until this long (ms) has passed without one. */
const NAMING_MS = 500;

/** Where the current task is now (none: out of tasks). */
function placeNow(): { task: Id; place: Place } | undefined {
  const m = store.model;
  const t = m.tasks.current;
  return t ? { task: t.id, place: threadOf(m, t)?.id ?? null } : undefined;
}

function go(place: Place): void {
  view.over = null;
  if (place !== null) switchTo(place);
  else if (view.current) void leave();
}

/** Start following (once the log is loaded); the returned function stops. */
export function followTask(): () => void {
  return $effect.root(() => {
    let last: string | undefined;
    let waiting: Place | undefined;
    /** Go now, or once you've left the sidebar. */
    const toward = (place: Place): void => {
      if (ui.windowFocused) waiting = place;
      else go(place);
    };
    $effect(() => {
      track(store.rev);
      const now = placeNow();
      const key = `${now?.task ?? ""}:${now?.place ?? ""}`;
      untrack(() => {
        const first = last === undefined;
        if (key === last) return;
        last = key;
        compose.offTask = false;
        if (first || !now) return;
        if (now.place !== null) return toward(now.place);
        setTimeout(() => {
          const later = placeNow();
          if (later?.task === now.task && later.place === null) toward(null);
        }, NAMING_MS);
      });
    });
    // A focus, from anywhere: the task becomes that thread's. (The sidebar following the task makes
    // a focus too: it's the task's own thread, so nothing changes.)
    let was: Id | null | undefined;
    $effect(() => {
      track(store.rev);
      const now = store.model.current?.id ?? null;
      untrack(() => {
        const before = was;
        was = now;
        if (before !== undefined && now !== null && now !== before) void taskFor(now, before);
      });
    });
    // Leaving the sidebar: it catches up with the task.
    $effect(() => {
      if (ui.windowFocused || waiting === undefined) return;
      const place = waiting;
      waiting = undefined;
      untrack(() => go(place));
    });
  });
}
