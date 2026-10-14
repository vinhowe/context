// The task palette (tasks.ts gives each task one of these, apart from the last few tasks'): twelve
// hues 30° apart around OKLCH's wheel, each as light as it can be (L 0.545–0.585) while white text
// on it keeps 4.6:1 contrast or better, at the most chroma (up to 0.17) a standard sRGB screen
// shows at that lightness. Hex, as computed from the OKLCH, so an alpha can be added.
const TASK_PALETTE = [
  "#cb4644", // oklch(0.580 0.170 25)
  "#bc5806", // oklch(0.575 0.150 50)
  "#9d6a0e", // oklch(0.565 0.115 75)
  "#7d7609", // oklch(0.555 0.115 105)
  "#2b860c", // oklch(0.545 0.170 140)
  "#128460", // oklch(0.545 0.110 165)
  "#138282", // oklch(0.550 0.090 195)
  "#017fa1", // oklch(0.555 0.105 225)
  "#1c75d6", // oklch(0.565 0.170 255)
  "#7264d7", // oklch(0.575 0.170 285)
  "#9f55be", // oklch(0.580 0.170 315)
  "#be4992", // oklch(0.585 0.170 345)
] as const;

export const taskColor = (i: number): string => TASK_PALETTE[i % TASK_PALETTE.length] ?? TASK_PALETTE[0];

/** A thread's color before it's been a task (it gets one then): in the boxes, and its bubble. */
export const NO_TASK = "#8a8a8a";
