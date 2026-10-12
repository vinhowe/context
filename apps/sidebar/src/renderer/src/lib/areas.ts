// Today's threads by structure: `in` is many-to-many and can loop, so this isn't a tree, but it
// has a top. An area is a top-level thread: a live, unfinished one filed in no other live,
// unfinished thread; or, where threads contain each other so that none of them is on top (a loop
// nothing else holds), each thread of that loop. A thread sits inside every area it can be reached
// from, so a thread in two areas shows under both (a mirror). All of it is worked out from the
// filings and the activity (recency.ts); nothing here is a fact of its own.
import type { Entry, Id, Model } from "$shared/model";
import { heldOf } from "./held";
import { activityOf, newestFirst } from "./recency";

export interface Areas {
  /** Every live, unfinished thread, most recently in first. */
  readonly threads: readonly Entry[];
  /** When each of them last had your attention (recency.ts). */
  readonly activity: ReadonlyMap<Id, string>;
  /** Until when each of them stays in view, by how often you've come back to it (held.ts). */
  readonly held: ReadonlyMap<Id, string>;
  /** The areas, the most recent activity within them first. */
  readonly tops: readonly Entry[];
  /** The live, unfinished threads a thread is filed in, in the order it was filed there. */
  parents(id: Id): readonly Id[];
  /** The live, unfinished threads filed in a thread, the most recent activity within them first. */
  inside(id: Id): readonly Entry[];
  /** The areas a thread sits inside, directly or not (an area itself: only through a loop), the
   *  biggest first. */
  areasOf(id: Id): readonly Id[];
  /** The latest activity in a thread or anywhere inside it. */
  within(id: Id): string;
}

const NONE: readonly never[] = [];

/** Every place reachable from `from` by `next`, `from` included, each once (loops and all). */
function reach(from: readonly Id[], next: (id: Id) => readonly Id[]): Set<Id> {
  const seen = new Set(from);
  for (const id of seen) for (const n of next(id)) seen.add(n);
  return seen;
}

/** Which live, unfinished threads are filed in which. */
function linksOf(live: ReadonlyMap<Id, Entry>): { kids: Map<Id, Id[]>; ups: Map<Id, Id[]> } {
  const kids = new Map<Id, Id[]>();
  const ups = new Map<Id, Id[]>();
  for (const t of live.values())
    for (const p of t.filings.keys()) {
      if (p === t.id || !live.has(p)) continue;
      kids.set(p, [...(kids.get(p) ?? NONE), t.id]);
      ups.set(t.id, [...(ups.get(t.id) ?? NONE), p]);
    }
  return { kids, ups };
}

/** The top: threads in no other, then the loops nothing else holds (a thread whose every
 *  container, all the way up, is also inside it). */
function topsOf(ids: readonly Id[], down: (id: Id) => readonly Id[], up: (id: Id) => readonly Id[]): Id[] {
  const roots = ids.filter((id) => !up(id).length);
  const held = reach(roots, down);
  const loops = ids.filter((id) => {
    if (held.has(id)) return false;
    const inside = reach([id], down);
    return [...reach([id], up)].every((a) => inside.has(a));
  });
  return [...roots, ...loops];
}

/** The areas each thread sits inside, the biggest (the most threads inside it) first. */
function areasBy(tops: readonly Id[], down: (id: Id) => readonly Id[]): Map<Id, Id[]> {
  const out = new Map<Id, Id[]>();
  const reached = tops.map((top) => ({ top, inside: reach([top], down) }));
  reached.sort((a, b) => b.inside.size - a.inside.size);
  for (const { top, inside } of reached)
    for (const id of inside) if (id !== top) out.set(id, [...(out.get(id) ?? NONE), top]);
  return out;
}

/** The latest activity in a thread or anywhere inside it, worked out when first asked. */
function withinOf(activity: ReadonlyMap<Id, string>, down: (id: Id) => readonly Id[]): (id: Id) => string {
  const latest = new Map<Id, string>();
  return (id) => {
    let at = latest.get(id);
    if (at !== undefined) return at;
    at = "";
    for (const d of reach([id], down)) {
      const a = activity.get(d) ?? "";
      if (a > at) at = a;
    }
    latest.set(id, at);
    return at;
  };
}

/** Today's structure, as of the model now (`today`: the day it is, for the plans). */
export function areasIn(m: Model, today: string): Areas {
  const activity = activityOf(m, today);
  const live = new Map<Id, Entry>();
  for (const t of m.threads()) if (activity.has(t.id)) live.set(t.id, t);
  const { kids, ups } = linksOf(live);
  const down = (id: Id): readonly Id[] => kids.get(id) ?? NONE;
  const up = (id: Id): readonly Id[] => ups.get(id) ?? NONE;
  const within = withinOf(activity, down);
  const sorted = new Map<Id, readonly Entry[]>();
  const order = newestFirst(within);
  const entries = (ids: readonly Id[]): Entry[] => ids.flatMap((id) => live.get(id) ?? NONE).sort(order);
  const tops = topsOf([...live.keys()], down, up);
  const areas = areasBy(tops, down);
  return {
    threads: [...live.values()],
    activity,
    held: heldOf(m, today, [...live.keys()]),
    tops: entries(tops),
    parents: up,
    inside: (id) => sorted.get(id) ?? sorted.set(id, entries(down(id))).get(id) ?? NONE,
    areasOf: (id) => areas.get(id) ?? NONE,
    within,
  };
}
