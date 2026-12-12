// Finding an entry by what it says (the `[[` picker, linkpick.svelte.ts): entries aren't named
// uniquely (only threads are), so search is how one is found, and has to be good. Every word typed
// must be in it, as the / filter matches them (fuzzy.ts: fzf-like within a word's stretch, `=word`
// exactly). Ranked by where the words are (all in its first line beats somewhere in its body; its
// first line exactly beats both), then by where it is (in the thread you're in first, then one
// inside it or it's inside, then anywhere), then by how recently anything happened in it. Each says
// where it lives and when it was written, so two that say the same are told apart.
import { hasWords, readWords, type Words } from "$shared/fuzzy";
import { titleOf, type Entry, type Id, type Model } from "$shared/model";

/** How many it offers. */
const SHOWN = 8;

export interface Found {
  entry: Entry;
  /** The thread it lives in (the first it was filed into), if any. */
  thread?: Entry;
}

/** How well the words match: its first line exactly, all in its first line, or somewhere in it
 *  (named threads rank ahead of unnamed bullets at the same match tier). */
function wordScore(e: Entry, w: Words, q: string): number {
  const title = titleOf(e).toLowerCase();
  const named = e.title ? 2 : 0;
  if (title === q) return 6 + named;
  if (hasWords(w, title)) return 4 + named;
  return hasWords(w, e.text.toLowerCase()) ? 1 : 0;
}

/** How near it is: in the thread you're in, in one inside it or that it's inside, or elsewhere. */
function nearScore(m: Model, e: Entry, here: Id | undefined): number {
  if (!here) return 0;
  if (e.filings.has(here) || e.id === here) return 3;
  const t = m.get(here);
  const kin = [...e.filings.keys()].some((f) => (t?.filings.has(f) ?? false) || (m.get(f)?.filings.has(here) ?? false));
  return kin ? 1 : 0;
}

/** The thread it lives in: the first it was filed into, of those still there. */
function home(m: Model, e: Entry): Entry | undefined {
  const first = [...e.filings.values()]
    .filter((f) => !m.get(f.thread)?.deleted)
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))[0];
  return first ? m.get(first.thread) : undefined;
}

/** Entries matching `query`, the best first; with nothing typed, the thread's own, newest first.
 *  Never what's out of sight (`hidden`), deleted, a break's, the thread itself, or `besides`. */
export function searchEntries(
  m: Model,
  query: string,
  o: { here?: Id; hidden: ReadonlySet<Id>; besides?: ReadonlySet<Id> },
): Found[] {
  const q = query.trim().toLowerCase();
  const w = readWords(q.split(/\s+/).filter(Boolean));
  // (Never the thread you're in itself: it's where the link goes. Private entries surface ONLY on exact full-name match.)
  const visible = (e: Entry): boolean => !e.deleted && e.id !== o.here && !o.besides?.has(e.id) && !!e.text.trim();
  const scored = [...m.entries.values()].flatMap((e) => {
    if (!visible(e)) return [];
    if (o.hidden.has(e.id)) {
      if (!q || titleOf(e).trim().toLowerCase() !== q) return [];
      return [{ e, s: (e.title ? 8 : 6) * 10 + nearScore(m, e, o.here) }];
    }
    const words = q ? wordScore(e, w, q) : nearScore(m, e, o.here) === 3 ? 1 : 0;
    return words ? [{ e, s: words * 10 + nearScore(m, e, o.here) }] : [];
  });
  return scored
    .sort((a, b) => b.s - a.s || (a.e.activeAt < b.e.activeAt ? 1 : a.e.activeAt > b.e.activeAt ? -1 : 0))
    .slice(0, SHOWN)
    .map(({ e }) => {
      const thread = home(m, e);
      return thread ? { entry: e, thread } : { entry: e };
    });
}
