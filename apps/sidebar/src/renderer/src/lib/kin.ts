// Threads inside the one you're in come first in the pickers (the finder, and # in the entry
// box): a thread filed in it, whatever else it's in too (a thread can be in several).
import { isThread, type Entry, type Id, type Model } from "$shared/model";

/** What being inside the current thread adds to a match's score (a name's start adds 10). */
export const CHILD_BIAS = 8;

/** The threads filed in `thread` (none: none). */
export function childrenOf(m: Model, thread: Id | undefined): ReadonlySet<Id> {
  if (!thread) return new Set();
  return new Set(
    m
      .members(thread)
      .filter((e) => isThread(e) && !e.deleted)
      .map((e) => e.id),
  );
}

/** `list` with the `children` first, each part in its order. */
export const childrenFirst = (list: readonly Entry[], children: ReadonlySet<Id>): Entry[] => [
  ...list.filter((e) => children.has(e.id)),
  ...list.filter((e) => !children.has(e.id)),
];
