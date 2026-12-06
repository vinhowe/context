/**
 * Fuzzy filtering for pickers: the query's characters must appear in order, case-insensitively.
 * Matches at word starts and in runs rank higher, so `so45` finds "Sonnet 4.5" before "Sonata 4 5".
 */

export interface FuzzyMatch<T> {
  readonly item: T;
  readonly score: number;
  /** Indexes of the matched characters in the text, for highlighting. */
  readonly positions: readonly number[];
}

export interface FuzzyFilterOptions<T> {
  /** Adjusts each matched item's score (never turns a non-match into a match). */
  readonly bias?: (item: T) => number;
  /** Minimum adjusted score required to keep an item (exclusive; e.g. `0` drops `score <= 0`). */
  readonly minScore?: number;
}

const WORD_BREAK = /[\s·\-_/.:()]/;

function isWordStart(text: string, index: number): boolean {
  if (index === 0) return true;
  const previous = text.charAt(index - 1);
  if (WORD_BREAK.test(previous)) return true;
  // camelCase and letter-to-digit boundaries
  const current = text.charAt(index);
  return (/[a-z]/.test(previous) && /[A-Z]/.test(current)) || (/[a-zA-Z]/.test(previous) && /[0-9]/.test(current));
}

/** Word starts and runs score up, gaps down; a match at the very start and a shorter text win ties. */
function scoreOf(text: string, positions: readonly number[]): number {
  let score = 0;
  let previous: number | null = null;
  for (const position of positions) {
    score += 1;
    if (isWordStart(text, position)) score += 6;
    if (previous !== null) {
      if (position === previous + 1) score += 4;
      score -= Math.min(position - previous - 1, 6) * 0.5;
    }
    previous = position;
  }
  if (positions[0] === 0) score += 3;
  return score - text.length * 0.01;
}

/** The best way `query` fits into `text`, or null. Greedy from each start, which is plenty here. */
export function fuzzyMatch(text: string, query: string): Omit<FuzzyMatch<never>, "item"> | null {
  const needle = query.toLowerCase().replace(/\s+/g, "");
  if (needle.length === 0) return { score: 0, positions: [] };
  const haystack = text.toLowerCase();
  let best: { score: number; positions: number[] } | null = null;
  const head = needle.charAt(0);
  for (let start = haystack.indexOf(head); start !== -1; start = haystack.indexOf(head, start + 1)) {
    const positions = [start];
    let cursor = start + 1;
    for (let q = 1; q < needle.length; q++) {
      const found = haystack.indexOf(needle.charAt(q), cursor);
      if (found === -1) {
        positions.length = 0;
        break;
      }
      positions.push(found);
      cursor = found + 1;
    }
    if (positions.length !== needle.length) break; // later starts cannot fit either
    const score = scoreOf(text, positions);
    if (best === null || score > best.score) best = { score, positions };
  }
  return best;
}

/** The items that match, best first; with no query, every item in its original order. */
export function fuzzyFilter<T>(
  items: readonly T[],
  query: string,
  text: (item: T) => string,
  options?: FuzzyFilterOptions<T>,
): FuzzyMatch<T>[] {
  const hasQuery = query.trim() !== "";
  const matches: (FuzzyMatch<T> & { readonly order: number })[] = [];
  items.forEach((item, order) => {
    const match = fuzzyMatch(text(item), query);
    if (!match) return;
    const score = hasQuery && options?.bias ? match.score + options.bias(item) : match.score;
    if (hasQuery && options?.minScore !== undefined && score <= options.minScore) return;
    matches.push({ item, order, score, positions: match.positions });
  });
  if (hasQuery) {
    matches.sort((a, b) => b.score - a.score || a.order - b.order);
  }
  return matches.map(({ item, score, positions }) => ({ item, score, positions }));
}
