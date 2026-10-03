// Stance colors: 1 (resisting) red through 5 (fully behind it) sky; 3 is neutral.
export const STANCE_TONE: Record<number, string> = {
  1: "bg-red-500/10 text-red-600 dark:bg-red-500/20 dark:text-red-400",
  2: "bg-amber-500/10 text-amber-700 dark:bg-amber-500/20 dark:text-amber-400",
  3: "bg-muted text-muted-foreground",
  4: "bg-emerald-500/10 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400",
  5: "bg-sky-500/10 text-sky-700 dark:bg-sky-500/20 dark:text-sky-400",
};
