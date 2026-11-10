// The parts of a day at Today (today.ts): its Plan, its week, its month and its log. gL shows the
// log, everything written that day from every thread (from a thread, today's); gL again, or q,
// goes back to the day's Plan.
import { leave, view } from "./view.svelte";

export async function toggleLog(): Promise<void> {
  view.over = null;
  if (view.current) {
    await leave();
    view.part = "log";
    return;
  }
  view.part = view.part === "log" ? "day" : "log";
}
