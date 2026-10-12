// What you type after :break: how long, which app, and (if you like) how far into the row before
// it and why. An app is called whatever you call it (the phone opens the limited app whose name
// matches, case aside; one it doesn't limit is still time in the day), and a name an earlier
// break used is offered as you type, and taken in its spelling.
import { parseLimit } from "./when";

export interface BreakArgs {
  minutes: number;
  app: string;
  /** Minutes into the row before it. */
  into?: number;
  why?: string;
}

/** Screen Time can't time less. */
const SHORTEST = 15;

const wordsOf = (s: string): string[] => s.split(/\s+/).filter(Boolean);
const lower = (s: string): string => s.toLowerCase();

/** The longest known name the words start with (case aside), else the first word; and how many
 *  words it took. */
function appOf(words: readonly string[], known: readonly string[]): { app: string; used: number } {
  const said = words.map(lower);
  const match = known
    .map((name) => ({ name, of: wordsOf(lower(name)) }))
    .filter(({ of }) => of.length > 0 && of.every((w, i) => said[i] === w))
    .sort((a, b) => b.of.length - a.of.length)[0];
  return match ? { app: match.name, used: match.of.length } : { app: words[0] ?? "", used: 1 };
}

/** "1h in": how far into the row before it. */
const intoOf = (words: readonly string[]): number | undefined =>
  lower(words[1] ?? "") === "in" ? parseLimit(lower(words[0] ?? "")) : undefined;

/** :break's line: `20m instagram`, then `1h in` if it comes partway through the row before it,
 *  then why, in words. */
export function parseBreak(arg: string, known: readonly string[]): BreakArgs | { error: string } {
  const [length = "", ...rest] = wordsOf(arg);
  const minutes = parseLimit(lower(length));
  if (minutes === undefined) return { error: "How long first: :break 20m instagram" };
  if (minutes < SHORTEST) return { error: `At least ${String(SHORTEST)}m: Screen Time can't time less` };
  if (!rest.length) return { error: "Which app: :break 20m instagram" };
  const { app, used } = appOf(rest, known);
  const after = rest.slice(used);
  const into = intoOf(after);
  const why = after.slice(into === undefined ? 0 : 2).join(" ");
  return { minutes, app, ...(into === undefined ? {} : { into }), ...(why ? { why } : {}) };
}

/** While the app's name is being typed (`break 20m ins`): the names earlier breaks used that start
 *  with what's typed so far, in the order given, and the line with each in place. */
export function appsFor(line: string, known: readonly string[]): { name: string; line: string }[] {
  const m = /^(\s*:?break\s+\S+\s+)(.*)$/i.exec(line);
  if (!m) return [];
  const [, head = "", typed = ""] = m;
  return known
    .filter((name) => lower(name).startsWith(lower(typed)) && lower(name) !== lower(typed))
    .map((name) => ({ name, line: `${head}${name} ` }));
}
