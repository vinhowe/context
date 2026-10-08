// What tasks are called, wherever they're shown (the picker, the row of bubbles at the bottom of
// the screen): a task's name, else the window most in front while it was current (the window
// history, main/attention.ts: "Xcode, Context"), else when it was ("10:40, 7m").
import { windowWords, type Span } from "$shared/attention";
import type { Bubble, TaskStrip } from "$shared/ipc";
import { titleOf, type Model } from "$shared/model";
import { timeIn, type Task } from "$shared/tasks";
import { taskColor } from "./taskcolors";
import { duration, stamp } from "./time";

/** Tasks before the current one in the row of bubbles. */
const RECENT_SHOWN = 4;

export const nameOf = (m: Model, t: Task): string | null => {
  const e = t.name ? m.get(t.name) : undefined;
  return e && !e.deleted ? titleOf(e) : null;
};

/** When a task was: "10:40, 7m" (no length under a second). */
export const whenOf = (t: Task): string =>
  [stamp(t.at), timeIn(t) >= 1000 ? duration(timeIn(t)) : null].filter(Boolean).join(", ");

/** A task's stretches as the current one, the one going on now included. */
export function spansOf(m: Model, t: Task): Span[] {
  const since = m.tasks.current?.id === t.id ? m.tasks.currentSince : undefined;
  return since === undefined ? t.spans : [...t.spans, { from: since, to: Date.now() }];
}

/** What the unnamed ones of `tasks` are called: each one's top window, else when it was. */
export async function called(m: Model, tasks: readonly Task[]): Promise<Map<string, string>> {
  const unnamed = tasks.filter((t) => !nameOf(m, t));
  const tops = await window.sidebar.topWindows(unnamed.map((t) => spansOf(m, t)));
  return new Map(
    unnamed.map((t, i) => {
      const top = tops[i]?.[0];
      return [t.id, top ? windowWords(top) : whenOf(t)];
    }),
  );
}

/** What a task is called, given what the unnamed ones are (`called`). */
export const callOf = (m: Model, t: Task, names: ReadonlyMap<string, string>): string =>
  nameOf(m, t) ?? names.get(t.id) ?? whenOf(t);

/** The row at the bottom of the screen: the last few tasks, then the current one (if any). */
export async function taskStrip(m: Model): Promise<TaskStrip | null> {
  const current = m.tasks.current;
  const recent = m.tasks
    .recent()
    .filter((t) => t.id !== current?.id)
    .slice(0, RECENT_SHOWN)
    .reverse();
  if (!current && !recent.length) return null;
  const names = await called(m, current ? [...recent, current] : recent);
  const bubble = (t: Task): Bubble => ({
    id: t.id,
    color: taskColor(t.color),
    label: callOf(m, t, names),
    spans: spansOf(m, t),
  });
  return { current: current ? bubble(current) : null, recent: recent.map(bubble) };
}
