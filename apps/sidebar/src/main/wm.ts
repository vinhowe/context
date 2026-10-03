// Strip geometry + the native window manager (native/wm.m). Without the addon (non-mac, or not
// built yet) everything degrades to "the sidebar is just a window".
import { createRequire } from "node:module";
import { join } from "node:path";
import { screen, type Display, type Rectangle } from "electron";
import { report } from "./diag.js";

export interface NativeWM {
  trusted(prompt?: boolean): boolean;
  modifierFlags(): number;
  pin(layout: { strip: Rectangle; usable: Rectangle }): void;
  unpin(restore?: boolean): number;
  sweep(pid?: number): number;
  yieldKey(): string;
  hasKey(): boolean;
  keyState(): unknown;
  panelBehavior(handle: Buffer): number;
  /** Is that display showing an app's fullscreen Space? (`how`: which check answered.) */
  fullscreenSpace(displayId: number): { fullscreen: boolean; how: "spaces" | "ax" };
  status(): { pinned: boolean; apps: number; tracked: number; pending: number; adjustments: number; trusted: boolean };
  windows(): Array<Record<string, unknown>>;
  drainLog(): string[];
}

/** NSEventModifierFlagOption */
export const OPTION_FLAG = 1 << 19;

export function loadNative(dir: string): NativeWM | null {
  if (process.platform !== "darwin") return null;
  try {
    const require = createRequire(import.meta.url);
    return require(join(dir, "native/build/Release/wm.node")) as NativeWM;
  } catch (err) {
    report({ source: "native", level: "warn", message: `native addon unavailable: ${(err as Error).message}` });
    return null;
  }
}

export type Side = "left" | "right";

export interface Layout {
  display: Display;
  strip: Rectangle;
  usable: Rectangle;
}

/** The strip hugs one edge of the display's work area (menu bar and Dock excluded). */
export function computeLayout(display: Display, side: Side, width: number): Layout {
  const wa = display.workArea;
  const w = Math.max(240, Math.min(Math.round(width), Math.floor(wa.width / 2)));
  const strip =
    side === "right"
      ? { x: wa.x + wa.width - w, y: wa.y, width: w, height: wa.height }
      : { x: wa.x, y: wa.y, width: w, height: wa.height };
  const usable =
    side === "right"
      ? { x: wa.x, y: wa.y, width: wa.width - w, height: wa.height }
      : { x: wa.x + w, y: wa.y, width: wa.width - w, height: wa.height };
  return { display, strip, usable };
}

export function findDisplay(id: number | undefined): Display {
  return screen.getAllDisplays().find((d) => d.id === id) ?? screen.getPrimaryDisplay();
}
