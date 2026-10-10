// What a filter looks through. `/` in a thread: the thread and everything inside it (its entries,
// its sub-threads' entries, and theirs; containment can loop, so each thread is visited once); at
// Today, everything: every filing in every thread, every entry in no thread, and every entry
// pinned overall, as pinned overall. g/: only the thread's own entries (at Today, those in no
// thread). One row per filing, so an entry filed in two threads in scope is two rows, each with its
// own thread and stance; they read as one log, oldest first.
import { stanceOverall } from "$shared/feel";
import { isThread, stanceIn, type Entry, type Id, type Model } from "$shared/model";
import { pinsAll } from "$shared/pins";
import { hasWords, wordsKey, type Words } from "$shared/fuzzy";
import { hasAnyWords, tagsMatch, type Filter } from "./filter";

/** An entry as filed in a thread (null: no thread, or pinned overall). */
export interface Filing {
  entry: Entry;
  thread: Id | null;
}

/** Where a filter applies (null: Today), and whether it looks inside (`/`) or not (g/). */
export interface Scope {
  place: Id | null;
  deep: boolean;
}

/** A thread and the threads inside it, and theirs, each once. */
export function insideOf(m: Model, top: Id): Id[] {
  const out = [top];
  const seen = new Set(out);
  for (const id of out)
    for (const e of m.members(id))
      if (isThread(e) && !seen.has(e.id)) {
        seen.add(e.id);
        out.push(e.id);
      }
  return out;
}

/** Each entry's place in time: the model takes in entries in the order every device agrees on
 *  (time, device, order made), and a late one replays into a new model, so the order they were
 *  taken in is their order in time. Kept per model, and extended as entries arrive. */
const ranks = new WeakMap<Model, { n: number; rank: Map<Entry, number> }>();

function rankOf(m: Model): Map<Entry, number> {
  let r = ranks.get(m);
  if (!r) ranks.set(m, (r = { n: 0, rank: new Map() }));
  if (r.n !== m.entries.size) {
    let i = 0;
    for (const e of m.entries.values()) if (i++ >= r.n) r.rank.set(e, i);
    r.n = m.entries.size;
  }
  return r.rank;
}

/** When it was filed there (overall, or in no thread: after its filings). */
const filedAt = (f: Filing): string => (f.thread ? (f.entry.filings.get(f.thread)?.at ?? "") : "~");

/** Oldest first; one entry's rows in the order it was filed. */
function inOrder(m: Model, filings: Filing[]): Filing[] {
  const rank = rankOf(m);
  const at = (f: Filing): number => rank.get(f.entry) ?? 0;
  return filings.sort((a, b) => at(a) - at(b) || (filedAt(a) < filedAt(b) ? -1 : 1));
}

/** Everything, in time: each entry's filings in threads still in view, then, if it's in none (and
 *  isn't a thread) or it's pinned overall, the entry with no thread. Already in order: no sort. */
function everything(m: Model): Filing[] {
  const overall = new Set(pinsAll(m).flatMap((p) => (p.thread === null ? [p.entry] : [])));
  const out: Filing[] = [];
  for (const entry of m.entries.values()) {
    if (entry.deleted) continue;
    let filed = false;
    for (const thread of entry.filings.keys()) {
      const t = m.get(thread);
      if (!t || t.deleted) continue;
      out.push({ entry, thread });
      filed = true;
    }
    if ((!filed && !isThread(entry)) || overall.has(entry.id)) out.push({ entry, thread: null });
  }
  return out;
}

/** The scopes worked out for one model at one revision (a filter turned on, off and on again, or
 *  changed, looks through the same filings). */
let kept: { model: Model; rev: number; byScope: Map<string, Filing[]> } | undefined;

/** Every filing in scope, oldest first, as of revision `rev` of the model. */
export function filingsAt(m: Model, rev: number, scope: Scope): Filing[] {
  if (kept?.model !== m || kept.rev !== rev) kept = { model: m, rev, byScope: new Map() };
  const key = `${scope.place ?? ""} ${String(scope.deep)}`;
  let out = kept.byScope.get(key);
  if (!out) kept.byScope.set(key, (out = filingsIn(m, scope)));
  return out;
}

/** Every filing in scope, oldest first. */
export function filingsIn(m: Model, { place, deep }: Scope): Filing[] {
  if (!place) return deep ? everything(m) : m.unfiled().map((entry) => ({ entry, thread: null }));
  const threads = deep ? insideOf(m, place) : [place];
  return inOrder(
    m,
    threads.flatMap((thread) => m.members(thread).map((entry) => ({ entry, thread }))),
  );
}

/** What's pinned, by thread ("": overall). */
function pinnedIn(m: Model): Map<string, Set<Id>> {
  const out = new Map<string, Set<Id>>();
  for (const p of pinsAll(m)) {
    const here = out.get(p.thread ?? "") ?? new Set<Id>();
    out.set(p.thread ?? "", here.add(p.entry));
  }
  return out;
}

/** What an entry's text was found to have: kept by entry until it's edited or the words change
 *  (thousands of entries are matched again on every new fact). */
interface Read {
  text: string;
  lower: string;
  /** The words last asked about (as wordsKey says them), and whether it has them. */
  words?: string;
  has?: boolean;
}
const read = new WeakMap<Entry, Read>();

function hasTheWords(e: Entry, words: Words, key: string): boolean {
  let r = read.get(e);
  if (r?.text !== e.text) read.set(e, (r = { text: e.text, lower: e.text.toLowerCase() }));
  if (r.words !== key) {
    r.words = key;
    r.has = hasWords(words, r.lower);
  }
  return !!r.has;
}

/** Whether a filing's # terms match: stance and pin as filed in its thread (none: every one). */
function tagsOf(m: Model, f: Filter): ((x: Filing) => boolean) | undefined {
  if (!f.stances && !f.pin) return undefined;
  const pinned = f.pin ? pinnedIn(m) : undefined;
  return ({ entry, thread }) =>
    tagsMatch(f, thread ? stanceIn(entry, thread) : stanceOverall(entry), !!pinned?.get(thread ?? "")?.has(entry.id));
}

/** The filings the filter shows: by stance and pin as filed in each one's thread, and by text. */
export function matching(m: Model, f: Filter, scope: readonly Filing[]): Filing[] {
  const tags = tagsOf(m, f);
  const key = hasAnyWords(f) ? wordsKey(f.words) : undefined;
  const out: Filing[] = [];
  for (const filing of scope) {
    if (tags && !tags(filing)) continue;
    if (key === undefined || hasTheWords(filing.entry, f.words, key)) out.push(filing);
  }
  return out;
}

/** Where a filter looks, in words, for the mode line (`title`: the thread's; none at Today). */
export const scopeWords = (title: string | undefined, deep: boolean): string =>
  title === undefined ? (deep ? "everywhere" : "in no thread") : deep ? `in ${title} and inside` : `in ${title} only`;
