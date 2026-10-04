// Subsequence fuzzy match: every query char must appear in order. Scores favor contiguous runs,
// word starts, and an early first hit; 0 means no match.
export function fuzzyScore(query: string, text: string): number {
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

const wordStart = (t: string, at: number): boolean => at === 0 || /[\s\-_/.]/.test(t[at - 1] ?? "");

/** The items that match, best first (ties keep their order). `bias` adjusts an item's score
 *  before the cut, so a penalty can drop a weak match entirely. */
export function fuzzyRank<T>(
  query: string,
  items: readonly T[],
  text: (item: T) => string,
  bias = (_item: T) => 0,
): T[] {
  return items
    .map((item) => ({ item, s: fuzzyScore(query, text(item)) + bias(item) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.item);
}

/** The first item whose text is exactly the query, ignoring case. */
export function exactMatch<T>(query: string, items: readonly T[], text: (item: T) => string): T | undefined {
  const q = query.toLowerCase();
  return items.find((item) => text(item).toLowerCase() === q);
}
