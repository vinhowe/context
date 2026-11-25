// Private threads. One said to be private is out of sight from everywhere but itself: it,
// everything filed in it, and the threads inside it (and theirs) leave Today (the day and its
// log), the threads view, filters, the ⌥Tab stack, other threads and the finder, which shows it
// only to its whole name typed. In it (or a thread inside it), everything shows as usual, and
// while you're there the window is out of screenshots (main/ipc.ts registerCaptureIpc). Saying so
// is a change, not navigation: undo puts it back.
import type { Id } from "./events";
import type { Model } from "./model";
import type { Standing } from "./livestore/standing";

/** Which threads are private, as it stands (livestore/standing.ts). */
export class Privacy {
  private readonly said: Standing<true>;

  constructor(said: Standing<true>) {
    this.said = said;
  }

  /** Said to be private itself (not only inside one that is). */
  has(thread: Id): boolean {
    return this.said.get(thread) === true;
  }

  /** Everything private: the private threads and all within them (containment can loop: each
   *  is looked in once). */
  scope(m: Model): ReadonlySet<Id> {
    const out = new Set<Id>();
    const todo = this.said.keys();
    for (let id = todo.pop(); id !== undefined; id = todo.pop()) {
      if (out.has(id)) continue;
      out.add(id);
      for (const inner of m.get(id)?.members ?? []) todo.push(inner);
    }
    return out;
  }
}
