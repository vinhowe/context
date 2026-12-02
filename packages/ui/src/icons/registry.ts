import { CANVAS_ICONS } from "./canvas-icons.ts";
import { CORE_ICONS } from "./core-icons.ts";
import type { IconDef } from "./types.ts";

export const ICONS = {
  ...CORE_ICONS,
  ...CANVAS_ICONS,
} as const satisfies Record<string, IconDef>;

export type IconName = keyof typeof ICONS;
