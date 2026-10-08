// The tasks at the bottom of the screen (main/border.ts), told to main whenever they change and
// every so often besides, since an unnamed task is called by the window most in front while it's
// current, and that changes as you work (taskwords.ts).
import { store } from "./store.svelte";
import { taskStrip } from "./taskwords";
import { track } from "./track";

/** How often the current task's window is looked at again. */
const AGAIN_MS = 20_000;

/** Called while the app sets up. */
export function showTasks(): void {
  let said = "null"; // main starts with none shown
  let asked = 0;
  const say = (): void => {
    const n = ++asked;
    void taskStrip(store.model).then((strip) => {
      const now = JSON.stringify(strip);
      if (n !== asked || now === said) return; // a later one is on its way, or nothing changed
      said = now;
      window.sidebar.showTask(strip);
    });
  };
  $effect(() => {
    track(store.rev);
    say();
  });
  $effect(() => {
    const timer = setInterval(say, AGAIN_MS);
    return () => {
      clearInterval(timer);
    };
  });
}
