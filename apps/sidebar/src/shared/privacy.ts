// Private threads. One said to be private is out of sight from everywhere but itself: it,
// everything filed in it, and the threads inside it (and theirs) leave Today (the day and its
// log), the threads view, filters, the ⌥Tab stack, other threads and the finder, which shows it
// only to its whole name typed. In it (or a thread inside it), everything shows as usual, and
// while you're there the window is out of screenshots (main/ipc.ts registerCaptureIpc). Saying so
// is a change, not navigation: undo puts it back.
import type { Draft, Id } from "./events";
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

/** Auto-mark any full thread (explicitly titled or opened) created or promoted inside a private
 *  thread so it carries its own explicit `private: true` fact in the log (undoable in the same batch). */
export function inheritPrivateThreads(model: Model, drafts: readonly Draft[]): Draft[] {
  const privateScope = new Set<Id>(model.privacy.scope(model));
  const created = new Set<Id>();
  const buffers = new Set<Id>();
  const becomingFullThread = new Set<Id>();
  const explicitPrivacy = new Set<Id>();
  const filedInto = new Map<Id, Id[]>();
  const membersAdded = new Map<Id, Id[]>();

  for (const d of drafts) {
    if (d.type === "create") {
      created.add(d.data.entry);
    } else if (d.type === "buffer" && d.data.thread) {
      buffers.add(d.data.thread);
    } else if (d.type === "private") {
      explicitPrivacy.add(d.data.thread);
      if (d.data.on) privateScope.add(d.data.thread);
    } else if (d.type === "title" && d.data.title?.trim()) {
      becomingFullThread.add(d.data.entry);
    } else if (d.type === "open") {
      becomingFullThread.add(d.data.entry);
    } else if (d.type === "file") {
      const parents = filedInto.get(d.data.entry) ?? [];
      parents.push(d.data.thread);
      filedInto.set(d.data.entry, parents);
      const members = membersAdded.get(d.data.thread) ?? [];
      members.push(d.data.entry);
      membersAdded.set(d.data.thread, members);
    }
  }

  if (privateScope.size === 0 || becomingFullThread.size === 0) return [...drafts];

  const candidates: Id[] = [];
  for (const id of becomingFullThread) {
    if (explicitPrivacy.has(id) || buffers.has(id) || model.buffers.has(id) || model.privacy.has(id)) continue;
    if (created.has(id)) {
      candidates.push(id);
      continue;
    }
    const existing = model.get(id);
    // Only auto-privatize existing entries when promoting a plain bullet into a full thread;
    // renaming or reopening a thread the user explicitly un-privatized keeps their choice.
    if (existing && !existing.deleted && !existing.title && existing.state === "none") {
      candidates.push(id);
    }
  }

  if (candidates.length === 0) return [...drafts];

  const inherited = new Set<Id>();
  const addedDrafts: Draft[] = [];
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const id of candidates) {
      if (inherited.has(id)) continue;
      const inPrivate =
        privateScope.has(id) ||
        (filedInto.get(id)?.some((p) => privateScope.has(p)) ?? false) ||
        (membersAdded.get(id)?.some((m) => privateScope.has(m)) ?? false);
      if (!inPrivate) continue;
      inherited.add(id);
      privateScope.add(id);
      addedDrafts.push({ type: "private", data: { thread: id, on: true } });
      progressed = true;
    }
  }

  return addedDrafts.length > 0 ? [...drafts, ...addedDrafts] : [...drafts];
}

/** Live, non-buffer full threads inside a private thread's scope that lack an explicit `private: true` fact. */
export function unmarkedPrivateChildThreads(model: Model, explicitlyOff?: ReadonlySet<Id>): Id[] {
  const scope = model.privacy.scope(model);
  if (scope.size === 0) return [];
  const out: Id[] = [];
  for (const id of scope) {
    if (model.privacy.has(id) || model.buffers.has(id) || explicitlyOff?.has(id)) continue;
    const entry = model.get(id);
    if (!entry || entry.deleted) continue;
    if (entry.title || entry.state !== "none") out.push(id);
  }
  return out;
}
