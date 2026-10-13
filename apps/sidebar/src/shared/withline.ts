// What you type after :with: the name of another of the day's rows, offered as you type, the
// closest first (fuzzy.ts, as the finder ranks).
import { fuzzyRank } from "./fuzzy";

/** While a row's name is typed (`with bl`): the day's rows' names that fit, the closest first,
 *  and the line with each in place (none: what's typed is one already). */
export function rowsFor(line: string, names: readonly string[]): { name: string; line: string }[] {
  // (:with's row, or :today's after its length: `today Read 30m with bl`.)
  const m = /^(\s*:?(?:today\s.*\s)?with\s+)(.*)$/i.exec(line);
  if (!m) return [];
  const [, head = "", typed = ""] = m;
  if (names.some((n) => n.toLowerCase() === typed.trim().toLowerCase())) return [];
  const fit = typed.trim() ? fuzzyRank(typed, names, (n) => n) : names;
  return fit.map((name) => ({ name, line: `${head}${name}` }));
}
