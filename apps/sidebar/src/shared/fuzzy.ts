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
    const wordStart = at === 0 || /[\s\-_/.]/.test(t[at - 1] ?? "");
    run = at === ti ? run + 1 : 1;
    score += 1 + run * 2 + (wordStart ? 4 : 0);
    ti = at + 1;
  }
  if (t.startsWith(q)) score += 10;
  return score + Math.max(0, 8 - first);
}
