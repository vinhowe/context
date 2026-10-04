// The / filter: which of a thread's entries to show. A filter is words and stance qualifiers, in
// the same #1–#5 the entry box uses: "#2", "#<3", "#>=4", "#1-2", "framing #>=4". Words match
// the text (all of them, case aside); stance qualifiers match the entry's stance as filed in the
// thread, and several of them mean any of those ("#<=2 #>=4": either end). An entry with no
// stance there matches no stance qualifier. Also: the stance preview's other side, and moving
// through past filters the way vim's / line does.
import type { Stance } from "$shared/model";

export interface Filter {
  words: string[];
  /** The stances it shows; none given: any, including none. */
  stances?: Stance[];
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
  for (const tok of line.split(/\s+/).filter(Boolean)) {
    const s = tok.startsWith("#") ? stancesOf(tok) : undefined;
    if (s?.length) {
      stanced = true;
      s.forEach((x) => stances.add(x));
    } else if (tok.startsWith("#") && /^#[<>=\d-]/.test(tok)) {
      return { error: `“${tok}” isn't a stance: #1–#5, #<3, #>=4, #1-2` };
    } else words.push(tok.toLowerCase());
  }
  return stanced ? { words, stances: ALL.filter((s) => stances.has(s)) } : { words };
}

/** What a filter is made of, in a word (for usage counts: never its words). */
export const shapeOf = (f: Filter): "stance" | "words" | "both" =>
  f.stances ? (f.words.length ? "both" : "stance") : "words";

export function matches(f: Filter, text: string, stance: Stance | undefined): boolean {
  if (f.stances && (stance === undefined || !f.stances.includes(stance))) return false;
  const t = text.toLowerCase();
  return f.words.every((w) => t.includes(w));
}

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

  constructor(
    past: string[],
    typed: string,
    private readonly line = typed,
  ) {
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
