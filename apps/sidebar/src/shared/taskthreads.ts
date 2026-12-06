// A named task is a thread: its name is the thread's. The sidebar starts no tasks now (its time
// tracking went, 2026-11-23, and the remote threads gateway went, 2026-12-04); what's left is
// reading historical task threads for F (parents.ts) and capture (hereNow).
import { isThread, type Entry, type Id, type Model } from "./model";
import type { Task } from "./tasks";

/** The task's thread: its name, if that's a thread. */
function threadOf(m: Model, t: Task): Entry | undefined {
  const e = t.name ? m.get(t.name) : undefined;
  return e && !e.deleted && isThread(e) ? e : undefined;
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
