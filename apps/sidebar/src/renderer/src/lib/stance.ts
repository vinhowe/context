// Stance colors, red (1, resisting) through yellow (3) to green (5, fully behind it): the stance
// badge, and the whole row of an entry with that stance (the entry's, feel.ts), tinted lightly so
// a log reads at a glance (more strongly when the row is selected). Written out in full, so the
// stylesheet has every class.
import type { Stance } from "$shared/model";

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
const stanceRow = (s: Stance, selected: boolean): string => ROW[s][selected ? 1 : 0];

/** A row's background: VISUAL amber capsule, stance tint, or sculpted rimmed selection highlight. */
export function rowTint(
  stance: Stance | null | undefined,
  selected: boolean,
  focused: boolean,
  visual = false,
): string {
  if (visual && selected) return "surface-row-visual";
  if (stance) return stanceRow(stance, selected);
  if (!selected) return "";
  return focused ? "surface-row-selected" : "surface-row-selected-muted";
}

/** A pin's icon in its stance's color (the pinned strip's cards: not a tint, so a pin doesn't
 *  read as one more row). */
export const STANCE_ICON: Record<Stance, string> = {
  1: "text-red-500",
  2: "text-orange-500",
  3: "text-yellow-500",
  4: "text-lime-500",
  5: "text-green-500",
};

/** A pinned entry's thick border, in its stance's color (none: a strong neutral one): its row in
 *  the log and its card in the pinned strip. */
export function pinBorder(s: Stance | undefined): string {
  const tone: Record<Stance, string> = {
    1: "border-red-500",
    2: "border-orange-500",
    3: "border-yellow-500",
    4: "border-lime-500",
    5: "border-green-500",
  };
  return `border-2 ${s ? tone[s] : "border-foreground/50"}`;
}
