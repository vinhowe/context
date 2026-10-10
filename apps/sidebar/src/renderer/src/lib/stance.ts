// Stance colors, red (1, resisting) through yellow (3) to green (5, fully behind it): the stance
// badge, and the whole row of an entry as filed in the thread it's shown under, tinted lightly so
// a log reads at a glance (more strongly when the row is selected). Written out in full, so the
// stylesheet has every class.
import { stanceOverall } from "$shared/feel";
import { stanceIn, type Entry, type Id, type Model, type Stance } from "$shared/model";

export const STANCE_TONE: Record<number, string> = {
  1: "bg-red-500/10 text-red-600 dark:bg-red-500/20 dark:text-red-400",
  2: "bg-orange-500/10 text-orange-700 dark:bg-orange-500/20 dark:text-orange-400",
  3: "bg-yellow-500/15 text-yellow-700 dark:bg-yellow-500/20 dark:text-yellow-400",
  4: "bg-lime-500/15 text-lime-700 dark:bg-lime-500/20 dark:text-lime-400",
  5: "bg-green-500/10 text-green-700 dark:bg-green-500/20 dark:text-green-400",
};

const ROW: Record<Stance, [rest: string, selected: string]> = {
  1: ["bg-red-500/[0.07] dark:bg-red-500/10", "bg-red-500/15 dark:bg-red-500/25"],
  2: ["bg-orange-500/[0.07] dark:bg-orange-500/10", "bg-orange-500/15 dark:bg-orange-500/25"],
  3: ["bg-yellow-500/10 dark:bg-yellow-500/10", "bg-yellow-500/20 dark:bg-yellow-500/25"],
  4: ["bg-lime-500/10 dark:bg-lime-500/10", "bg-lime-500/20 dark:bg-lime-500/25"],
  5: ["bg-green-500/[0.07] dark:bg-green-500/10", "bg-green-500/15 dark:bg-green-500/25"],
};

/** A row's background by its stance: light at rest, stronger when selected. */
export const stanceRow = (s: Stance, selected: boolean): string => ROW[s][selected ? 1 : 0];

/** The threads an entry is filed in that are still in view. */
const liveThreads = (e: Entry, m: Model): Id[] => [...e.filings.keys()].filter((t) => m.get(t)?.deleted !== true);

/** What a row's stance is toward: the thread it's shown under; at Today (shown under none), every
 *  thread it's in, or with none, overall (null). */
export function stanceHomes(e: Entry, context: Id | null, m: Model): (Id | null)[] {
  if (context) return [context];
  const threads = liveThreads(e, m);
  return threads.length ? threads : [null];
}

/** The stances a row shows, each once: toward its homes (stanceHomes). At Today an entry in two
 *  threads can be a 5 toward one and a 2 toward the other; then both show. */
export function stancesOf(e: Entry, context: Id | null, m: Model): Stance[] {
  const all = stanceHomes(e, context, m).map((t) => (t ? stanceIn(e, t) : stanceOverall(e)));
  return [...new Set(all.filter((s): s is Stance => s !== undefined))].sort();
}
