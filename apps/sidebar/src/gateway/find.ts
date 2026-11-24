// Finding a thread by what was typed after # in a Claude Code prompt (hook.ts), as the finder
// finds one, but stricter: a name that finds nothing makes a new thread, so prose-like loose
// matches mustn't count. A whole title (any case) is that thread, private ones too; otherwise
// a thread whose words the name starts, word by word ("skill pr", "skill practice"), among the
// threads in view (privacy.ts). Finished threads count only when nothing unfinished does. Names
// find, ids identify (names.ts): two live threads called the same are a choice, never one taken,
// none asked about: where you are settles it (one is the thread you're in, inside it, holds it, or
// sits beside it in a parent), else the most recently active is taken, and the answer names the
// others (`others`), so a wrong one is a switch in the sidebar away. Nothing is ever typed to pick.
import { startsWords } from "../shared/fuzzy";
import { isThread, titleOf, type Entry, type Id, type Model } from "../shared/model";
import { named, nameKey } from "../shared/names";
import { hereNow } from "../shared/taskthreads";

export type Found = { found: Entry; others?: Entry[] } | { ambiguous: Entry[] } | { none: true };

/** Is it where you are: the thread you're in, inside it, holding it, or beside it in a parent? */
function near(m: Model, t: Entry): boolean {
  const here = hereNow(m);
  if (!here) return false;
  if (t.id === here.id || t.filings.has(here.id) || here.filings.has(t.id)) return true;
  return [...t.filings.keys()].some((p) => here.filings.has(p));
}

/** Several called the same (the most recently active first): the one where you are, if just one
 *  is; else the most recently active. The rest are named in the answer. */
function settled(m: Model, twins: Entry[]): Found {
  const close = twins.filter((t) => near(m, t));
  const taken = (close.length === 1 ? close[0] : undefined) ?? twins[0];
  if (!taken) return { none: true };
  return { found: taken, others: twins.filter((t) => t !== taken) };
}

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
  const wholeLive = named(m, name, whole);
  if (wholeLive.length > 1) return settled(m, wholeLive);
  const best = wholeLive[0] ?? whole[0];
  if (best) return { found: best };
  if (exact) return { none: true };
  const starts = visible.filter((t) => startsWords(name, titleOf(t)));
  const live = starts.filter(unfinished);
  const pool = live.length ? live : starts;
  const [only, ...more] = pool;
  if (!only) return { none: true };
  if (!more.length) return { found: only };
  // (Several, all called the same: settled as a whole name is.)
  const one = new Set(pool.map((t) => nameKey(titleOf(t)))).size === 1;
  return one ? settled(m, named(m, titleOf(only), pool)) : { ambiguous: pool };
}
