// A named task is a thread: its name is the thread's, and its time is time in that thread. Naming
// a task finds the live thread called that (case aside) or makes one; picking a thread in the
// picker that's never been a task starts one in it. A task named before this, whose name is an
// entry of its own and not a thread, becomes one when you go back to it: the thread called the
// same, if there is one, else its name made a thread. Nothing earlier is rewritten; it's said as
// you go. An unnamed task is only time, until something's written in it.
import { newId } from "$shared/ids";
import { isThread, titleOf, type Draft, type Entry, type Id, type Model } from "$shared/model";
import { freshColor, type Task } from "$shared/tasks";

const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The live thread called `name`, case aside (not finished, not deleted). */
function threadNamed(m: Model, name: string, besides?: Id): Entry | undefined {
  return m
    .threads()
    .find((t) => t.id !== besides && !t.deleted && t.state !== "resolved" && sameName(titleOf(t), name));
}

/** The task's thread: its name, if that's a thread. */
export function threadOf(m: Model, t: Task): Entry | undefined {
  const e = t.name ? m.get(t.name) : undefined;
  return e && !e.deleted && isThread(e) ? e : undefined;
}

/** The facts that name `task` `name`, and its thread: the one called that, or a new one. */
export function naming(m: Model, task: Id, name: string): { thread: Id; drafts: Draft[] } {
  const there = threadNamed(m, name);
  if (there) return { thread: there.id, drafts: [{ type: "name", data: { task, entry: there.id } }] };
  const entry = newId();
  const drafts: Draft[] = [
    { type: "create", data: { entry, text: name } },
    { type: "open", data: { entry } },
    { type: "name", data: { task, entry } },
  ];
  return { thread: entry, drafts };
}

/** Going back to a task named before names were threads: the facts that make its name one. */
export function asThread(m: Model, t: Task): Draft[] {
  const name = t.name ? m.get(t.name) : undefined;
  if (!name || name.deleted || isThread(name)) return [];
  const there = threadNamed(m, titleOf(name), name.id);
  if (there) return [{ type: "name", data: { task: t.id, entry: there.id } }];
  return [{ type: "open", data: { entry: name.id } }];
}

/** Where a thread likely belongs: the threads you were in when its tasks began, the most recent
 *  first. */
export function likelyParents(m: Model, thread: Id): Id[] {
  const out: Id[] = [];
  for (const t of m.tasks.recent()) {
    if (t.from && t.from !== thread && !out.includes(t.from) && threadOf(m, t)?.id === thread) out.push(t.from);
  }
  return out;
}

/** The latest task in a thread (the most recently current). */
export const latestIn = (m: Model, thread: Id): Task | undefined =>
  m.tasks.recent().find((t) => threadOf(m, t)?.id === thread);

/** Chance from the moment of a press, well mixed: as good as random to the eye, and the same again
 *  under the behavior record's clock (a new task's color). */
export const pressChance = (): number => (Math.imul(Date.now() % 2 ** 31, 2654435761) >>> 0) / 2 ** 32;

/** Being in `thread` is starting there (every focus switches the task): the facts that make it the
 *  task, its latest back, else one begun in it and named by it, in one; none if it's the task's
 *  own already. `from`: the thread you were in. */
export function taskDraftsFor(m: Model, thread: Id, from: Id | null): Draft[] {
  const current = m.tasks.current;
  if (current && threadOf(m, current)?.id === thread) return [];
  const latest = latestIn(m, thread);
  if (latest) return [{ type: "back", data: { task: latest.id } }, ...asThread(m, latest)];
  return [{ type: "task", data: { color: freshColor(m.tasks, pressChance), from, name: thread } }];
}
