// Stance colors, red (1, resisting) through yellow (3) to green (5, fully behind it): the stance
// badge, and the whole row of an entry as filed in the thread it's shown under, tinted lightly so
// a log reads at a glance (more strongly when the row is selected). Written out in full, so the
// stylesheet has every class.
import type { Entry, Id, Model, Stance } from "$shared/model";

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

/** The thread a row's stance is about: the one it's shown under; at Today (shown under none), the
 *  one thread it's filed in, if it's in just one. With several, it's a 5 toward one and a 2
 *  toward another, so which one is a question only going there answers. */
export function stanceHome(e: Entry, context: Id | null, m: Model): Id | undefined {
  if (context) return context;
  const [only, ...more] = liveThreads(e, m);
  return more.length ? undefined : only;
}

/** Why a row at Today has no stance to set: in no thread, or in several. */
export const noStanceHome = (e: Entry, m: Model): string =>
  liveThreads(e, m).length
    ? "In several threads: set its stance in one of them ([[gd]] goes there)"
    : "In no thread: [[f]] files it, then it can have a stance there";
