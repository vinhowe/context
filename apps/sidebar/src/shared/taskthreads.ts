// A named task is a thread: its name is the thread's. The sidebar starts no tasks now (its time
// tracking went, 2026-11-23, and the remote threads gateway went, 2026-12-04); what's left is
// reading historical task threads for F (parents.ts) and capture (hereNow). A task named before
// names were threads, whose name is an entry of its own and not a thread, can be promoted via
// `asThread` when replayed. Nothing earlier is rewritten.
import { isThread, titleOf, type Draft, type Entry, type Id, type Model } from "./model";
import { named } from "./names";
import type { Task } from "./tasks";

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

/** Where you are now: the current task's thread (none current: nowhere). */
export function hereNow(m: Model): Entry | undefined {
  const t = m.tasks.current;
  return t ? threadOf(m, t) : undefined;
}
