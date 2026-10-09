// Private threads. One said to be private is out of sight from everywhere but itself: it,
// everything filed in it, and the threads inside it (and theirs) leave Today (the day and its
// log), the threads view, filters, the ⌥Tab stack, other threads and the finder, which shows it
// only to its whole name typed. In it (or a thread inside it), everything shows as usual, and
// while you're there nothing of the screen is kept: no task screenshots, no window history
// (main/attention.ts). Saying so is a change, not navigation: undo puts it back.
import type { Envelope, Id } from "./events";
import type { Model } from "./model";

export class Privacy {
  private readonly on = new Set<Id>();

  set({ data }: Envelope<"private">): void {
    if (data.on) this.on.add(data.thread);
    else this.on.delete(data.thread);
  }

  /** Said to be private itself (not only inside one that is). */
  has(thread: Id): boolean {
    return this.on.has(thread);
  }

  /** Everything private: the private threads and all within them (containment can loop: each
   *  is looked in once). */
  scope(m: Model): ReadonlySet<Id> {
    const out = new Set<Id>();
    const todo = [...this.on];
    for (let id = todo.pop(); id !== undefined; id = todo.pop()) {
      if (out.has(id)) continue;
      out.add(id);
      for (const inner of m.get(id)?.members ?? []) todo.push(inner);
    }
    return out;
  }
}

export const PRIVACY_APPLY: { private: (m: Model, ev: Envelope<"private">) => void } = {
  private: (m, ev) => {
    m.privacy.set(ev);
  },
};
