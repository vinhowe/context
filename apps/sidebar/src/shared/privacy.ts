// Private threads. One said to be private is out of sight from everywhere but itself: it,
// everything filed in it, and the threads inside it (and theirs) leave Today (the day and its
// log), the threads view, filters, the ⌥Tab stack, other threads and the finder, which shows it
// only to its whole name typed. In it (or a thread inside it), everything shows as usual, and
// while you're there the window is out of screenshots (main/ipc.ts registerCaptureIpc). Saying so
// is a change, not navigation: undo puts it back.
import type { Id } from "./events";
import type { Model } from "./model";

/** Which threads are private, as it stands. */
export class Privacy {
  private readonly threads = new Set<Id>();

  set(thread: Id, on: boolean): void {
    if (on) this.threads.add(thread);
    else this.threads.delete(thread);
  }

  /** Said to be private itself (not only inside one that is). */
  has(thread: Id): boolean {
    return this.threads.has(thread);
  }

  /** Everything reachable inside the given root thread ids (cycle-safe). */
  scopeOf(m: Model, roots: Iterable<Id>): ReadonlySet<Id> {
    const out = new Set<Id>();
    const todo = [...roots];
    for (let id = todo.pop(); id !== undefined; id = todo.pop()) {
      if (out.has(id)) continue;
      out.add(id);
      for (const inner of m.get(id)?.members ?? []) todo.push(inner);
    }
    return out;
  }

  /** Everything private: the private threads and all within them (containment can loop: each
   *  is looked in once). */
  scope(m: Model): ReadonlySet<Id> {
    return this.scopeOf(m, this.threads);
  }

  /** The enclosing private root thread for `id` (itself if marked private, else nearest ancestor
   *  in `this.threads`, cycle-safe). */
  rootOf(m: Model, id: Id): Id | undefined {
    if (this.threads.has(id)) return id;
    const seen = new Set<Id>([id]);
    const queue: Id[] = [id];
    for (let cur = queue.shift(); cur !== undefined; cur = queue.shift()) {
      for (const parentId of m.get(cur)?.filings.keys() ?? []) {
        if (this.threads.has(parentId)) return parentId;
        if (!seen.has(parentId)) {
          seen.add(parentId);
          queue.push(parentId);
        }
      }
    }
    return undefined;
  }

  /** Discreet generic label for a private thread or entry inside one: `Thread N`. */
  genericLabel(m: Model, id: Id): string {
    const root = this.rootOf(m, id) ?? id;
    return `Thread ${String(m.threadOrdinal(root))}`;
  }
}
