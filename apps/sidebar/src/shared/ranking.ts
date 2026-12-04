// Comparing within a list (docs/compare.md): "this or that?" between two entries of a thread, as
// Context offers it in place of scrolling X. A sitting's choices are one fact (`compare {thread,
// items, picks}`); every entry's score is worked out from all of them, replayed through TrueSkill
// (each a mean and how unsure it is), and stored nowhere. Scores are a thread's: the same entry
// ranks for one list's purpose, not for all. What to ask next is the pair whose answer would teach
// the most about the top of the list. The phone and Context follow the same rules (compare.cases).
import type { Id } from "./events";
import type { Entry } from "./model";

export interface RankableEntry {
  readonly id: Id;
  readonly crossed?: boolean | undefined;
  readonly members: ReadonlySet<Id>;
}
export interface RankingModel<E extends RankableEntry = Entry> {
  readonly rankings: Rankings;
  members(id: Id): readonly E[];
}

/** TrueSkill's usual numbers: a new entry's mean and spread, and how much one choice can say. */
const MU = 25;
const SIGMA = MU / 3;
const BETA = SIGMA / 2;
/** How many at the top the asking is about. */
const TOP = 3;

export interface Score {
  mu: number;
  sigma: number;
}

/** Abramowitz and Stegun 7.1.26, for erf: the phone uses the same, so scores agree exactly. */
function erf(x: number): number {
  const s = x < 0 ? -1 : 1;
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
}
const cdf = (x: number): number => 0.5 * (1 + erf(x / Math.SQRT2));
const pdf = (x: number): number => Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI);

/** One choice: `won` preferred to `lost`. */
function chose(won: Score, lost: Score): [Score, Score] {
  const c2 = 2 * BETA * BETA + won.sigma ** 2 + lost.sigma ** 2;
  const c = Math.sqrt(c2);
  const t = (won.mu - lost.mu) / c;
  const v = pdf(t) / Math.max(cdf(t), 1e-12);
  const w = v * (v + t);
  const after = (s: Score, sign: number): Score => ({
    mu: s.mu + sign * (s.sigma ** 2 / c) * v,
    sigma: Math.sqrt(s.sigma ** 2 * Math.max(1 - (s.sigma ** 2 / c2) * w, 1e-6)),
  });
  return [after(won, 1), after(lost, -1)];
}

/** A sitting's choices, as its `compare` fact has them: each pair of picks the winner, then the
 *  loser, by place in `items`. */
export interface Sitting {
  items: readonly Id[];
  picks: readonly number[];
}

/** The scores, with a sitting's choices added on. */
function replay(scores: Map<Id, Score>, { items, picks }: Sitting): void {
  const of = (id: Id): Score => scores.get(id) ?? { mu: MU, sigma: SIGMA };
  for (let i = 0; i + 1 < picks.length; i += 2) {
    const won = items[picks[i] ?? -1];
    const lost = items[picks[i + 1] ?? -1];
    if (won === undefined || lost === undefined || won === lost) continue;
    const [w, l] = chose(of(won), of(lost));
    scores.set(won, w);
    scores.set(lost, l);
  }
}

/** Every thread's scores, as its sittings' choices add up. */
const isIds = (v: unknown): v is Id[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const isNums = (v: unknown): v is number[] => Array.isArray(v) && v.every((x) => typeof x === "number");

/** A sitting as the table holds it (livestore/sittings.ts), checked. */
function sittingFrom(v: unknown): Sitting | null {
  if (typeof v !== "object" || v === null) return null;
  const r = v as Record<string, unknown>;
  const items: unknown = JSON.parse(String(r.items));
  const picks: unknown = JSON.parse(String(r.picks));
  return isIds(items) && isNums(picks) ? { items, picks } : null;
}

/** Each list's scores, worked out from its sittings when asked (again after a `compare`: `stale`). */
export class Rankings {
  private readonly scores = new Map<Id, Map<Id, Score>>();

  private readonly sittingsOf: (thread: Id) => readonly unknown[];

  constructor(sittingsOf: (thread: Id) => readonly unknown[]) {
    this.sittingsOf = sittingsOf;
  }

  stale(): void {
    this.scores.clear();
  }

  private logged(thread: Id): Map<Id, Score> {
    let s = this.scores.get(thread);
    if (s) return s;
    s = new Map<Id, Score>();
    for (const r of this.sittingsOf(thread)) {
      const sitting = sittingFrom(r);
      if (sitting) replay(s, sitting);
    }
    this.scores.set(thread, s);
    return s;
  }

  /** A thread's scores (never compared: a new one's), with a sitting still going, not yet a fact,
   *  added on (to a copy: the log's stay as they are). */
  in(thread: Id, going?: Sitting): (entry: Id) => Score {
    const logged = this.logged(thread);
    const scores = going ? new Map(logged) : logged;
    if (going) replay(scores, going);
    return (entry) => scores.get(entry) ?? { mu: MU, sigma: SIGMA };
  }
}

/** How a list is asked about, besides its thread: the sitting still going, its choices not yet a
 *  fact; the entries compared, when they aren't just the thread's own (Context's reading: every
 *  entry in it at any depth); the pair just asked. */
export interface Asking<E extends RankableEntry = Entry> {
  going?: Sitting | undefined;
  among?: readonly E[] | undefined;
  last?: readonly [Id, Id] | undefined;
  /** Pairs shown already but not answered (Context: in another tab), not to be asked again while
   *  there are others; nor, while there are enough others, the entries of the latest two. */
  shown?: readonly (readonly [Id, Id])[] | undefined;
  /** To pick at random among the few pairs that would teach most (Math.random's: a number in
   *  [0, 1)); without it, always the one that teaches most. */
  rand?: (() => number) | undefined;
}

/** How many of the pairs that would teach most a random pick is among. */
const PICK = 5;

/** What a thread's comparing is about: its entries still in it (or those it's `among`), not crossed
 *  off, not threads. */
const comparable = <E extends RankableEntry>(m: RankingModel<E>, thread: Id, among?: readonly E[]): E[] =>
  (among ?? m.members(thread)).filter((e) => !e.crossed && e.members.size === 0);

const byId = (a: RankableEntry, b: RankableEntry): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** A thread's entries by score, the best first (the mean; ties, by id); with a sitting still going,
 *  its choices count too. */
export function ranked<E extends RankableEntry = Entry>(
  m: RankingModel<E>,
  thread: Id,
  { going, among }: Asking<E> = {},
): { entry: E; score: Score }[] {
  const of = m.rankings.in(thread, going);
  return comparable(m, thread, among)
    .map((entry) => ({ entry, score: of(entry.id) }))
    .sort((a, b) => b.score.mu - a.score.mu || byId(a.entry, b.entry));
}

/** How close a choice between two would be (TrueSkill's match quality: 1 a toss-up, near 0 sure). */
function quality(a: Score, b: Score): number {
  const c2 = 2 * BETA * BETA + a.sigma ** 2 + b.sigma ** 2;
  return Math.sqrt((2 * BETA * BETA) / c2) * Math.exp(-((a.mu - b.mu) ** 2) / (2 * c2));
}

/** How many of the latest pairs shown keep their entries out of the next, while there are others. */
const RECENT = 2;

const key = (a: Id, b: Id): string => (a < b ? `${a} ${b}` : `${b} ${a}`);

/** A sitting's choices, as pairs. */
function pairsOf({ items, picks }: Sitting): [Id, Id][] {
  const out: [Id, Id][] = [];
  for (let i = 0; i + 1 < picks.length; i += 2) {
    const a = items[picks[i] ?? -1];
    const b = items[picks[i + 1] ?? -1];
    if (a !== undefined && b !== undefined) out.push([a, b]);
  }
  return out;
}

/** The pairs not to ask again: the sitting's so far, those shown already, and the one just asked. */
function askedIn<E extends RankableEntry>({ going, last, shown = [] }: Asking<E>): Set<string> {
  const pairs = [...shown, ...(going ? pairsOf(going) : []), ...(last ? [last] : [])];
  return new Set(pairs.map((p) => key(...p)));
}

/** Of those that could still be in the top few (their mean plus twice their spread reaching the
 *  few's least, less twice theirs). */
function couldTop(all: readonly { score: Score }[]): number[] {
  const floors = all.map((r) => r.score.mu - 2 * r.score.sigma).sort((a, b) => b - a);
  const floor = floors[Math.min(TOP, all.length) - 1] ?? -Infinity;
  return all.flatMap((r, i) => (r.score.mu + 2 * r.score.sigma >= floor ? [i] : []));
}

/** How much an answer between these two would teach: a close choice, between ones it's unsure of. */
const teaches = (a: Score, b: Score): number => quality(a, b) * (a.sigma ** 2 + b.sigma ** 2);

/** Of the pairs among `pool` (positions in `all`), the one that teaches most, not one `asked`. */
function bestPair<E extends RankableEntry>(
  all: { entry: E; score: Score }[],
  pool: number[],
  asked: Set<string>,
  rand?: () => number,
): [E, E] | undefined {
  const pairs: { t: number; pair: [E, E] }[] = [];
  for (const [n, i] of pool.entries())
    for (const j of pool.slice(n + 1)) {
      const a = all[i];
      const b = all[j];
      if (a && b && !asked.has(key(a.entry.id, b.entry.id)))
        pairs.push({ t: teaches(a.score, b.score), pair: [a.entry, b.entry] });
    }
  pairs.sort((x, y) => y.t - x.t);
  const at = rand ? Math.floor(rand() * Math.min(PICK, pairs.length)) : 0;
  return pairs[at]?.pair;
}

/** What to ask next: of the pairs among those that could still be in the top few, the one whose
 *  answer would teach the most, counting the choices of a sitting still going (else it asks the
 *  same few again until it's written). Never a pair the sitting has asked, nor the one just asked:
 *  past the top few's, the rest of the list's; all asked, any but the last; with only one, it.
 *  None: fewer than two to compare. */
export function nextPair<E extends RankableEntry = Entry>(
  m: RankingModel<E>,
  thread: Id,
  asking: Asking<E> = {},
): [E, E] | undefined {
  const { last } = asking;
  const all = ranked(m, thread, asking);
  if (all.length < 2) return undefined;
  const could = couldTop(all);
  const every = all.map((_, i) => i);
  const asked = askedIn(asking);
  const recent = new Set((asking.shown ?? []).slice(-RECENT).flat());
  const fresh = (pool: number[]): number[] => pool.filter((i) => !recent.has(all[i]?.entry.id ?? ""));
  const notLast = new Set(last ? [key(...last)] : []);
  const tries: [number[], Set<string>][] = [
    [fresh(could), asked],
    [fresh(every), asked],
    [could, asked],
    [every, asked],
    [every, notLast],
    [every, new Set()],
  ];
  for (const [pool, not] of tries) {
    const pair = bestPair(all, pool, not, asking.rand);
    if (pair) return pair;
  }
  return undefined;
}
