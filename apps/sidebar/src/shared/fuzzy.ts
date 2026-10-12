// Subsequence fuzzy match: every query char must appear in order. Scores favor contiguous runs,
// word starts, and an early first hit; 0 means no match. fuzzyScore and startsWords stand alone
// (nothing outside them), so the pedal box's page carries them as they are (main/boxpage.ts).
export function fuzzyScore(query: string, text: string): number {
  const wordStart = (t: string, at: number): boolean => at === 0 || /[\s\-_/.]/.test(t[at - 1] ?? "");
  const q = query.toLowerCase().trim();
  if (!q) return 1;
  const t = text.toLowerCase();
  let score = 0;
  let ti = 0;
  let run = 0;
  let first = -1;
  for (const ch of q) {
    if (ch === " ") continue;
    const at = t.indexOf(ch, ti);
    if (at < 0) return 0;
    if (first < 0) first = at;
    run = at === ti ? run + 1 : 1;
    score += 1 + run * 2 + (wordStart(t, at) ? 4 : 0);
    ti = at + 1;
  }
  if (t.startsWith(q)) score += 10;
  return score + Math.max(0, 8 - first);
}

/** The items that match, best first (ties keep their order). `bias` adjusts a match's score
 *  before the cut, so a penalty can drop a weak match entirely; it never makes a match of what
 *  doesn't match. */
export function fuzzyRank<T>(
  query: string,
  items: readonly T[],
  text: (item: T) => string,
  bias = (_item: T) => 0,
): T[] {
  return items
    .map((item) => {
      const s = fuzzyScore(query, text(item));
      return { item, s: s > 0 ? s + bias(item) : 0 };
    })
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.item);
}

/** A name typed word by word: each word starts one of the text's words, in order ("skill pr" is
 *  "skill practice"; "spring pro", "Spring 2027 project roadmap"). Stricter than fuzzy, so prose
 *  after a # doesn't keep matching. */
export function startsWords(query: string, text: string): boolean {
  const want = query.toLowerCase().split(/\s+/).filter(Boolean);
  const words = text.toLowerCase().split(/\s+/);
  let at = 0;
  for (const w of want) {
    while (at < words.length && !words[at]?.startsWith(w)) at++;
    if (at++ >= words.length) return false;
  }
  return true;
}

/** The first item whose text is exactly the query, ignoring case. */
export function exactMatch<T>(query: string, items: readonly T[], text: (item: T) => string): T | undefined {
  const q = query.toLowerCase();
  return items.find((item) => text(item).toLowerCase() === q);
}

// ---- Searching text by words (the / filter, the ? key list) -----------------------------------
// Each word matches the way fzf matches it: its letters in order (a missing letter, "jbap" for
// "job apps"), but only within a stretch at most half again as long as the word, so a word doesn't
// match letters strewn across a long entry (with thousands of entries, it would match noise).
// Words of one or two letters match only as they're written. "=word" asks for exactly that word
// (case aside). The order things are in never changes: matching decides in or out, not rank.

/** A search's words, lower-cased: matched fuzzily, or (`=word`) exactly. */
export interface Words {
  fuzzy: string[];
  exact: string[];
}

/** Words as typed ("=word": exact). A lone "=" asks for nothing. */
export function readWords(tokens: readonly string[]): Words {
  const out: Words = { fuzzy: [], exact: [] };
  for (const tok of tokens) {
    const w = tok.toLowerCase();
    if (w.startsWith("=")) {
      if (w.length > 1) out.exact.push(w.slice(1));
    } else if (w) out.fuzzy.push(w);
  }
  return out;
}

/** The word's letters, in order, within a stretch of the (lower-cased) text at most half again
 *  as long as the word; a word of one or two letters, only as written. */
export function fuzzyHas(word: string, text: string): boolean {
  if (text.includes(word)) return true;
  const n = word.length;
  const first = word[0];
  if (n <= 2 || first === undefined) return false;
  const span = n + Math.floor(n / 2);
  for (let s = text.indexOf(first); s >= 0 && s + n <= text.length; s = text.indexOf(first, s + 1)) {
    let i = 1;
    const end = Math.min(text.length, s + span);
    for (let t = s + 1; i < n && t < end; t++) if (text[t] === word[i]) i++;
    if (i === n) return true;
  }
  return false;
}

/** The words in one line, the same for the same words however they were typed. */
export const wordsKey = (w: Words): string => `${w.fuzzy.join(" ")}\n${w.exact.join(" ")}`;

/** Every word is in the (lower-cased) text: fuzzily, or exactly for `=word`. */
export const hasWords = (w: Words, text: string): boolean =>
  w.exact.every((x) => text.includes(x)) && w.fuzzy.every((x) => fuzzyHas(x, text));
