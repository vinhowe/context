// The / filter: which entries to show. A filter is words and # terms, in the same #1–#5 the entry
// box uses: "#2", "#<3", "#>=4", "#1-2", "#pin", "framing #>=4". # terms mean any of them: a
// stance qualifier matches the entry's stance as filed in the row's thread ("#<=2 #>=4": either
// end; an entry with no stance there matches none), #pin an entry pinned there (with no thread:
// pinned overall). Words must all match, fuzzily as fzf does, or "=word" exactly ($shared/fuzzy).
// Also: the stance preview's other side, and moving through past filters the way vim's / line
// does.
import { hasWords, readWords, type Words } from "$shared/fuzzy";
import type { Stance } from "$shared/model";

export interface Filter {
  words: Words;
  /** The stances it shows (with `pin`: or pinned); neither given, any. */
  stances?: Stance[];
  pin?: boolean;
}

/** A row as the filter sees it: its entry's text, lower-cased, and its stance and pin as filed in
 *  its thread (no thread: pinned overall). */
export interface Seen {
  text: string;
  stance: Stance | undefined;
  pinned: boolean;
}

const ALL: Stance[] = [1, 2, 3, 4, 5];
const COMPARE: Record<string, (s: Stance, n: number) => boolean> = {
  "<": (s, n) => s < n,
  "<=": (s, n) => s <= n,
  ">": (s, n) => s > n,
  ">=": (s, n) => s >= n,
  "": (s, n) => s === n,
};

/** "#2", "#<3", "#>=4", "#1-2" → the stances it means (none: it isn't one). */
function stancesOf(tok: string): Stance[] | undefined {
  const range = /^#([1-5])-([1-5])$/.exec(tok);
  if (range) return ALL.filter((s) => s >= Number(range[1]) && s <= Number(range[2]));
  const m = /^#(<=|>=|<|>)?([1-5])$/.exec(tok);
  const compare = m ? COMPARE[m[1] ?? ""] : undefined;
  return m && compare ? ALL.filter((s) => compare(s, Number(m[2]))) : undefined;
}

/** A filter line, read. A # that isn't a stance ("#6", "#<1") says so rather than matching words. */
export function parseFilter(line: string): Filter | { error: string } {
  const words: string[] = [];
  const stances = new Set<Stance>();
  let stanced = false;
  let pin = false;
  for (const tok of line.split(/\s+/).filter(Boolean)) {
    const s = tok.startsWith("#") ? stancesOf(tok) : undefined;
    if (s?.length) {
      stanced = true;
      s.forEach((x) => stances.add(x));
    } else if (tok.toLowerCase() === "#pin") pin = true;
    else if (tok.startsWith("#") && /^#[<>=\d-]/.test(tok)) {
      return { error: `“${tok}” isn't a stance: #1–#5, #<3, #>=4, #1-2` };
    } else words.push(tok);
  }
  return {
    words: readWords(words),
    ...(stanced ? { stances: ALL.filter((s) => stances.has(s)) } : {}),
    ...(pin ? { pin } : {}),
  };
}

/** It has words to match (not only # terms). */
export const hasAnyWords = (f: Filter): boolean => f.words.fuzzy.length + f.words.exact.length > 0;

/** What a filter is made of, in a word (for usage counts: never its words). */
export function shapeOf(f: Filter): "stance" | "pin" | "relevant" | "words" | "both" {
  const tag = f.stances ? (f.pin ? "relevant" : "stance") : f.pin ? "pin" : undefined;
  if (!tag) return "words";
  return hasAnyWords(f) ? "both" : tag;
}

/** The # terms: any of them (none: any row). */
export function tagsMatch(f: Filter, stance: Stance | undefined, pinned: boolean): boolean {
  if (!f.stances && !f.pin) return true;
  return (stance !== undefined && !!f.stances?.includes(stance)) || (!!f.pin && pinned);
}

/** The # terms (any of them), then the words (all of them). */
export const matches = (f: Filter, row: Seen): boolean =>
  tagsMatch(f, row.stance, row.pinned) && (!hasAnyWords(f) || hasWords(f.words, row.text));

/** Writing at a stance, what the other self said: 1–2 see 4–5, 4–5 see 1–2, 3 sees both ends. */
export function otherSide(s: Stance): Stance[] {
  if (s <= 2) return [4, 5];
  if (s >= 4) return [1, 2];
  return [1, 2, 4, 5];
}

const LINES: Partial<Record<string, string>> = { "4,5": "#>=4", "1,2": "#<=2", "1,2,4,5": "#<=2 #>=4" };

/** Stances as a filter line: [4, 5] → "#>=4", [1, 2] → "#<=2", [1, 2, 4, 5] → "#<=2 #>=4". */
export const stanceLine = (stances: Stance[]): string =>
  LINES[stances.join(",")] ?? stances.map((s) => `#${String(s)}`).join(" ");

/** Moving through past filters from the line as typed, like vim's / history: ↑ goes to the
 *  newest older one that starts with what was typed, ↓ back toward it, past the newest: the
 *  line again. `past` is oldest first. `line` is what the line held when the walk started, if
 *  that isn't what was typed (the / line opens on the thread's filter, which nobody typed: every
 *  past filter but that one is a step back). */
export class HistoryWalk {
  private at: number;
  private readonly hits: string[];
  private readonly line: string;

  constructor(past: string[], typed: string, line = typed) {
    this.line = line;
    this.hits = past.filter((p) => p.startsWith(typed) && p !== line);
    this.at = this.hits.length;
  }

  older(): string | undefined {
    if (this.at === 0) return undefined;
    return this.hits[--this.at];
  }

  newer(): string | undefined {
    if (this.at >= this.hits.length) return undefined;
    this.at++;
    return this.at === this.hits.length ? this.line : this.hits[this.at];
  }
}

/** A filter used: newest last, each once, at most `cap` kept. */
export function remember(past: string[], line: string, cap = 100): string[] {
  const l = line.trim();
  return l ? [...past.filter((p) => p !== l), l].slice(-cap) : past;
}
