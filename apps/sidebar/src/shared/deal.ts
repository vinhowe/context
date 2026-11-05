// The day's deck of coherence entries (cohere.ts), as the phone deals it: what's filed in the thread
// called coherence and in threads inside it (not the threads themselves), not crossed off, not
// cohered that day yet; in an order that holds all day and changes the next (FNV-1a of "<day>
// <id>"); at most twelve.
import { isThread, titleOf, type Id, type Model } from "./model";

/** At most this many in a day's deck. */
const DEALT = 12;

/** The thread that holds coherence entries: the one called "coherence" (any case), in view. */
function coherenceThread(m: Model): Id | undefined {
  for (const e of m.entries.values()) if (!e.deleted && titleOf(e).trim().toLowerCase() === "coherence") return e.id;
  return undefined;
}

/** FNV-1a, 32 bits. */
function fnv(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Every entry filed in `root` or in threads inside it, not the threads themselves. */
function inside(m: Model, root: Id): Id[] {
  const found: Id[] = [];
  const seen = new Set<Id>([root]);
  const queue = [root];
  for (let t = queue.shift(); t !== undefined; t = queue.shift()) {
    for (const id of m.get(t)?.members ?? []) {
      const e = m.get(id);
      if (!e || e.deleted || seen.has(id)) continue;
      seen.add(id);
      if (isThread(e)) queue.push(id);
      else found.push(id);
    }
  }
  return found;
}

/** That day's deck. */
export function dealOn(m: Model, day: string): Id[] {
  const root = coherenceThread(m);
  if (!root) return [];
  return inside(m, root)
    .filter((id) => !m.get(id)?.crossed && !m.coheres.has(day, id))
    .sort((a, b) => fnv(`${day} ${a}`) - fnv(`${day} ${b}`))
    .slice(0, DEALT);
}
