// An area's color, for its dot: one of a few hues kept apart from the stance scale (red through
// green), given in the order the areas were made, so two areas never look alike while there are
// seven or fewer. Written out in full, so the stylesheet has every class.
import type { Entry, Id } from "$shared/model";

const TONES = [
  "bg-blue-500",
  "bg-violet-500",
  "bg-teal-500",
  "bg-pink-500",
  "bg-indigo-500",
  "bg-cyan-500",
  "bg-slate-400",
] as const;

/** Each area's color, by the order the areas were made (then id): no two share one until there
 *  are more than there are colors, and an area keeps its color while the areas made before it
 *  stay. */
export function areaTones(areas: readonly Entry[]): Map<Id, string> {
  const made = [...areas].sort((a, b) =>
    a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1,
  );
  return new Map(made.map((a, i) => [a.id, TONES[i % TONES.length] ?? TONES[0]]));
}

/** An area that isn't in the list (gone since): the first color. */
export const toneOf = (tones: Map<Id, string>, area: Id): string => tones.get(area) ?? TONES[0];
