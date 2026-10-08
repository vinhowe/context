// The task palette (tasks.ts gives each task one of these, apart from the last few tasks'): twelve
// hues far enough apart to tell at a glance on a thin border, in the order of the color wheel.
const TASK_PALETTE = [
  "#ef4444",
  "#f97316",
  "#eab308",
  "#84cc16",
  "#10b981",
  "#14b8a6",
  "#0ea5e9",
  "#3b82f6",
  "#6366f1",
  "#a855f7",
  "#d946ef",
  "#f43f5e",
] as const;

export const taskColor = (i: number): string => TASK_PALETTE[i % TASK_PALETTE.length] ?? TASK_PALETTE[0];
