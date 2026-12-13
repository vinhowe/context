// Strip geometry + the native window manager (native/wm.m). Without the addon (non-mac, or not
// built yet) everything degrades to "the sidebar is just a window".
import { createRequire } from "node:module";
import { join } from "node:path";
import { screen, type Display, type Rectangle } from "electron";
import type { Side } from "$shared/ipc";
import { report } from "./diag.js";

export interface NativeWM {
  trusted(prompt?: boolean): boolean;
  modifierFlags(): number;
  mouseDown?: () => boolean;
  pin(layout: { strip: Rectangle; usable: Rectangle }): void;
  /** Stop keeping the strip clear, putting windows back (`restore`); returns at once, unless
   *  `quitting` (then it waits until they're back). */
  unpin(restore?: boolean, quitting?: boolean): void;
  yieldKey(): string;
  keyState(): unknown;
  panelBehavior(handle: Buffer): number;
  /** Tune a macOS 26+ window's corner radius (pt) to stay concentric with its top-left chrome. */
  setWindowCornerRadius?(handle: Buffer, radius: number): boolean;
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
  /** Exact macOS phys_footprint and resident_size (KiB) per PID via proc_pid_rusage(RUSAGE_INFO_V4). */
  processFootprints?(pids: readonly number[]): Record<string, { footprintKb: number; residentKb: number }>;
  /** Remove delivered notifications from macOS Notification Center (all when omitted, or matching `title`). */
  clearNotifications?(title?: string): void;
  /** Report where notification banners are, each time they change (native/banners.m); whether it
   *  can (Accessibility trust, Notification Center running). */
  watchBanners(cb: (banners: Rectangle[]) => void): boolean;
  /** Report right ⌘ going down (0) and up (1) on its own, and anything else (2), with when it
   *  happened and when it's heard (ms since boot); whether keys going to other apps can be seen
   *  (native/taps.m). */
  watchTaps(cb: (kind: number, at: number, now: number) => void): boolean;
}

/** NSEventModifierFlagControl */
export const CONTROL_FLAG = 1 << 18;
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
  /** Reserved edge strip that pinned windows stay clear of (panel + breathing gap). */
  strip: Rectangle;
  /** Floating rounded sidebar window bounds, inset from screen edges and the strip's inner edge. */
  panel: Rectangle;
  usable: Rectangle;
}

/** Horizontal breathing margin around the floating rounded sidebar panel (outer and inner edges).
 *  Top and bottom stay flush with `display.workArea` so the panel aligns with adjacent windows. */
export const PANEL_INSET = 8;

/** The sidebar floats as a rounded panel inset horizontally from one edge of the display's work
 *  area (menu bar and Dock excluded) and flush top/bottom with other windows; `strip` reserves the
 *  panel plus its horizontal breathing margin so tiled windows stay clear beside it. */
export function computeLayout(display: Display, side: Side, width: number): Layout {
  const wa = display.workArea;
  const maxW = Math.max(240, Math.floor(wa.width / 2) - 2 * PANEL_INSET);
  const w = Math.max(240, Math.min(Math.round(width), maxW));
  const stripW = Math.min(wa.width, w + 2 * PANEL_INSET);
  const strip =
    side === "right"
      ? { x: wa.x + wa.width - stripW, y: wa.y, width: stripW, height: wa.height }
      : { x: wa.x, y: wa.y, width: stripW, height: wa.height };
  const panel = {
    x: side === "right" ? wa.x + wa.width - PANEL_INSET - w : wa.x + PANEL_INSET,
    y: wa.y,
    width: w,
    height: wa.height,
  };
  const usable =
    side === "right"
      ? { x: wa.x, y: wa.y, width: wa.width - stripW, height: wa.height }
      : { x: wa.x + stripW, y: wa.y, width: wa.width - stripW, height: wa.height };
  return { display, strip, panel, usable };
}

/** The window over `columns` panes of the panel's width (the renderer's panes, panes.svelte.ts):
 *  growing away from the screen's edge, over other windows, while the strip they're kept out of
 *  stays as it is. */
export function widened(panel: Rectangle, side: Side, columns: number): Rectangle {
  const width = panel.width * Math.max(1, columns);
  return { ...panel, width, x: side === "right" ? panel.x + panel.width - width : panel.x };
}

/** The sidebar lives on the primary display (the one with the menu bar). */
export function sidebarDisplay(): Display {
  return screen.getPrimaryDisplay();
}
