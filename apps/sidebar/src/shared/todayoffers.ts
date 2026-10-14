// What :today offers while its name is typed: what you'd plan again (what's been on a recent day's
// plan, then the threads), so planning the same things day over day is picking them, not writing
// them again. Ranked as # ranks threads: the name exactly first, then, once a space is typed,
// word by word (startsWords), else fuzzy (fuzzy.ts). Picking one plans it; a name that's none of
// them is something new.
import { exactMatch, fuzzyRank, startsWords } from "./fuzzy";
import { parseToday } from "./todayline";

export interface Plannable {
  id: string;
  name: string;
}

/** The name being typed after :today ("" before any), or nothing once a length, a time, a part of
 *  the day or `with` follows it. */
function typedName(line: string): { head: string; name: string } | undefined {
  const m = /^(\s*:?today\s+)(.*)$/i.exec(line);
  if (!m) return undefined;
  const [, head = "", typed = ""] = m;
  if (!typed.trim()) return { head, name: "" };
  const said = parseToday(typed);
  if ("error" in said || said.limit !== undefined || said.at || said.part || said.with !== undefined) return undefined;
  return { head, name: said.name };
}

/** `items` that fit `q`, the closest first (all of them, as they are, for nothing typed). */
function plannableFit<T extends Plannable>(q: string, items: readonly T[]): T[] {
  if (!q.trim()) return [...items];
  const exact = exactMatch(q.trim(), items, (i) => i.name);
  const fit = /\s/.test(q.trim()) ? items.filter((i) => startsWords(q, i.name)) : fuzzyRank(q, items, (i) => i.name);
  return exact ? [exact, ...fit.filter((i) => i !== exact)] : fit;
}

/** While :today's name is typed: what fits, and the line with each in place, ready for a length
 *  (none: what's typed is one already). */
export function plannableFor(line: string, items: readonly Plannable[]): { name: string; line: string }[] {
  const t = typedName(line);
  if (!t || (t.name && exactMatch(t.name, items, (i) => i.name))) return [];
  return plannableFit(t.name, items).map((i) => ({ name: i.name, line: `${t.head}${i.name} ` }));
}
