// What a long absence ends (away.ts decides when): the thread you're in, if this machine put you
// in it, and the task you're on, if this machine switched to it, each as of when you went away.
// Focus is the person's: in a thread or on a task from the phone, the laptop being shut doesn't
// take you out.
import type { Draft, Ev, Model } from "$shared/model";

/** The device that last switched tasks (a pedal, a focus, a start: `task` or `back`). */
function switchedOn(events: readonly Ev[]): string | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e?.type === "task" || e?.type === "back") return e.device;
  }
  return undefined;
}

/** The facts that end the absence: an unfocus and a back to no task, each if it's this
 *  `device`'s to end, as of `since`. */
export function awayDrafts(m: Model, events: readonly Ev[], device: string, since: string): Draft[] {
  const out: Draft[] = [];
  const current = m.current;
  if (current && m.openVisit()?.device === device) {
    out.push({ type: "unfocus", data: { thread: current.id, reason: "idle", since } });
  }
  if (m.tasks.currents.length && switchedOn(events) === device) out.push({ type: "back", data: { at: since } });
  return out;
}
