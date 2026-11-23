// Strip geometry + the native window manager (native/wm.m). Without the addon (non-mac, or not
// built yet) everything degrades to "the sidebar is just a window".
import { timeTracking } from "$shared/timetracking";
import { createRequire } from "node:module";
import { join } from "node:path";
import { screen, type Display, type Rectangle } from "electron";
import type { Side } from "$shared/ipc";
import { report } from "./diag.js";

export interface NativeWM {
  trusted(prompt?: boolean): boolean;
  modifierFlags(): number;
  pin(layout: { strip: Rectangle; usable: Rectangle }): void;
  /** Stop keeping the strip clear, putting windows back (`restore`); returns at once, unless
   *  `quitting` (then it waits until they're back). */
  unpin(restore?: boolean, quitting?: boolean): void;
  yieldKey(): string;
  keyState(): unknown;
  panelBehavior(handle: Buffer): number;
  /** Is that display showing an app's fullscreen Space? (`how`: which check answered.) */
  fullscreenSpace(displayId: number): { fullscreen: boolean; how: "spaces" | "ax" };
  /** Debug: the window manager's counts (null: its thread was busy). */
  status(): {
    pinned: boolean;
    apps: number;
    tracked: number;
    pending: number;
    adjustments: number;
    trusted: boolean;
  } | null;
  windows(): Record<string, unknown>[];
  drainLog(): string[];
  /** Keep macOS from App Napping the app (idle system sleep still allowed). */
  noNap(): void;
  /** Report right ⌘ going down (0) and up (1) on its own, and anything else (2), with when it
   *  happened and when it's heard (ms since boot); whether keys going to other apps can be seen
   *  (native/taps.m). */
  /** The frontmost app and its focused window's title (native/front.m). */
  frontWindow(): Promise<{ app: string; title: string } | null>;
  /** Where the Dock's icons are now (global points; native/dock.m). */
  dockFrame(): Promise<{ x: number; y: number; w: number; h: number } | null>;
  /** Take F13 and F16 from every app and report them going down and up (native/pedals.m); whether
   *  it could. */
  watchPedals(cb: (key: number, down: boolean) => void): boolean;
  /** Report where notification banners are, each time they change (native/banners.m); whether it
   *  can (Accessibility trust, Notification Center running). */
  watchBanners(cb: (banners: Rectangle[]) => void): boolean;
  watchTaps(cb: (kind: number, at: number, now: number) => void): boolean;
}

/** NSEventModifierFlagOption */
export const OPTION_FLAG = 1 << 19;

export function loadNative(dir: string): NativeWM | null {
  if (process.platform !== "darwin") return null;
  try {
    const require = createRequire(import.meta.url);
    return require(join(dir, "native/build/Release/wm.node")) as NativeWM;
  } catch (err) {
    report({
      source: "native",
      level: "warn",
      message: `native addon unavailable: ${err instanceof Error ? err.message : String(err)}`,
    });
    return null;
  }
}

export interface Layout {
  display: Display;
  strip: Rectangle;
  usable: Rectangle;
}

/** Room kept clear along the bottom for the tasks' bubbles (borderpage.ts lays them out in it);
 *  none while time tracking is off (timetracking.ts). */
const BUBBLE_ROOM = timeTracking() ? 40 : 0;

/** The strip hugs one edge of the display's work area (menu bar and Dock excluded); other windows
 *  get the rest, less the bubbles' room along the bottom. */
export function computeLayout(display: Display, side: Side, width: number): Layout {
  const wa = display.workArea;
  const w = Math.max(240, Math.min(Math.round(width), Math.floor(wa.width / 2)));
  const strip =
    side === "right"
      ? { x: wa.x + wa.width - w, y: wa.y, width: w, height: wa.height }
      : { x: wa.x, y: wa.y, width: w, height: wa.height };
  const usable =
    side === "right"
      ? { x: wa.x, y: wa.y, width: wa.width - w, height: wa.height - BUBBLE_ROOM }
      : { x: wa.x + w, y: wa.y, width: wa.width - w, height: wa.height - BUBBLE_ROOM };
  return { display, strip, usable };
}

/** The window over `columns` panes of the strip's width (the renderer's panes, panes.svelte.ts):
 *  growing away from the screen's edge, over other windows, while the strip they're kept out of
 *  stays as it is. */
export function widened(strip: Rectangle, side: Side, columns: number): Rectangle {
  const width = strip.width * Math.max(1, columns);
  return { ...strip, width, x: side === "right" ? strip.x + strip.width - width : strip.x };
}

/** The sidebar lives on the primary display (the one with the menu bar). */
export function sidebarDisplay(): Display {
  return screen.getPrimaryDisplay();
}
