// A named task is a thread: its name is the thread's. The sidebar starts no tasks now (its time
// tracking went, 2026-11-23); what's left is the gateway's switch when Claude is messaged in a
// thread (gateway/go.ts), and where a thread likely belongs, for F (parents.ts). A task named
// before names were threads, whose name is an entry of its own and not a thread, becomes one when
// it's gone back to: the thread called the same, if there is one, else its name made a thread.
// Nothing earlier is rewritten; it's said as it happens.
import { isThread, titleOf, type Draft, type Entry, type Id, type Model } from "./model";
import { named } from "./names";
import { freshColor, type Task } from "./tasks";

/** The live thread called `name` (of several, the most recently active: nothing's offered here). */
const threadNamed = (m: Model, name: string, besides?: Id): Entry | undefined =>
  named(m, name).find((t) => t.id !== besides);

/** The task's thread: its name, if that's a thread. */
export function threadOf(m: Model, t: Task): Entry | undefined {
  const e = t.name ? m.get(t.name) : undefined;
  return e && !e.deleted && isThread(e) ? e : undefined;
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
const latestIn = (m: Model, thread: Id): Task | undefined =>
  m.tasks.recent().find((t) => threadOf(m, t)?.id === thread);

/** Chance from the moment of a message, well mixed: as good as random to the eye (a new task's
 *  color). */
const pressChance = (): number => (Math.imul(Date.now() % 2 ** 31, 2654435761) >>> 0) / 2 ** 32;

/** A switch to `thread` (a message to Claude, the gateway's): the facts that make it the task,
 *  its latest back, else one begun in it and named by it, in one; none if it's the task's own
 *  already. `from`: the thread you were in. */
/** Where you are now: the current task's thread (none current: nowhere). */
export function hereNow(m: Model): Entry | undefined {
  const t = m.tasks.current;
  return t ? threadOf(m, t) : undefined;
}

export function taskDraftsFor(m: Model, thread: Id, from: Id | null): Draft[] {
  const current = m.tasks.current;
  if (current && threadOf(m, current)?.id === thread) return [];
  const latest = latestIn(m, thread);
  if (latest) return [{ type: "back", data: { task: latest.id } }, ...asThread(m, latest)];
  return [{ type: "task", data: { color: freshColor(m.tasks, pressChance), from, name: thread } }];
}
