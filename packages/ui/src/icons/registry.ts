import { CANVAS_ICONS } from "./canvas-icons.ts";
import { CORE_ICONS } from "./core-icons.ts";
import { STATUS_ICONS } from "./status-icons.ts";
import type { IconDef } from "./types.ts";
import { WORKSPACE_ICONS } from "./workspace-icons.ts";

export const ICONS = {
  ...CORE_ICONS,
  ...CANVAS_ICONS,
  ...STATUS_ICONS,
  ...WORKSPACE_ICONS,
} as const satisfies Record<string, IconDef>;

export type IconName = keyof typeof ICONS;
