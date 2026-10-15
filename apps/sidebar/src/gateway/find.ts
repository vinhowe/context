// Finding a thread by what was typed after # in a Claude Code prompt (hook.ts), as the finder
// finds one, but stricter: a name that finds nothing makes a new thread, so prose-like loose
// matches mustn't count. A whole title (any case) is that thread, private ones too; otherwise
// a thread whose words the name starts, word by word ("skill pr", "skill practice"), among the
// threads in view (privacy.ts). Finished threads count only when nothing unfinished does. Names
// find, ids identify (names.ts): two live threads called the same are a choice, never one taken.
import { startsWords } from "../shared/fuzzy";
import { isThread, titleOf, type Entry, type Id, type Model } from "../shared/model";
import { nameKey } from "../shared/names";

export type Found = { found: Entry } | { ambiguous: Entry[] } | { none: true };

/** Where to look: every thread, or only those filed in one. */
function threadsIn(m: Model, under: Id | null): { all: readonly Entry[]; visible: readonly Entry[] } {
  if (under === null) {
    const hidden = m.privacy.scope(m);
    const all = m.threads();
    return { all, visible: all.filter((t) => !hidden.has(t.id)) };
  }
  // Inside a thread you named, everything in it shows, as it does when you're there.
  const kids = m.members(under).filter(isThread);
  return { all: kids, visible: kids };
}

const unfinished = (t: Entry) => t.state !== "resolved";

/** `exact`: the name was quoted, so only a whole title finds anything. */
export function findThread(m: Model, name: string, under: Id | null, exact = false): Found {
  const { all, visible } = threadsIn(m, under);
  const whole = all.filter((t) => nameKey(titleOf(t)) === nameKey(name));
  const wholeLive = whole.filter(unfinished);
  if (wholeLive.length > 1) return { ambiguous: wholeLive };
  const best = wholeLive[0] ?? whole[0];
  if (best) return { found: best };
  if (exact) return { none: true };
  const starts = visible.filter((t) => startsWords(name, titleOf(t)));
  const live = starts.filter(unfinished);
  const pool = live.length ? live : starts;
  const [only, ...more] = pool;
  if (!only) return { none: true };
  return more.length ? { ambiguous: pool } : { found: only };
}
