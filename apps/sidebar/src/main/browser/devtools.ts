// Pure docked right-hand DevTools geometry and shortcut routing for embedded browser views.
import { clampDevToolsWidth, DEVTOOLS_DIVIDER_PX } from "../../shared/browser-ipc.js";
import type { BrowserInputAction } from "./shortcuts.js";

const FORWARDED_DEVTOOLS_HOST_COMMANDS = new Set([
  "open-command-bar",
  "toggle-sidebar",
  "mru-next",
  "mru-prev",
  "toggle-pin",
]);

export interface SplitViewportBounds {
  readonly page: Electron.Rectangle;
  readonly devtools: Electron.Rectangle | null;
}

/** Split the browser viewport rect into left page bounds and right docked DevTools bounds. */
export function computeSplitBounds(
  full: Electron.Rectangle,
  devtoolsOpen: boolean,
  requestedWidth: number | undefined,
  htmlFullscreen: boolean,
): SplitViewportBounds {
  if (!devtoolsOpen || htmlFullscreen || full.width <= 0 || full.height <= 0) {
    return { page: full, devtools: null };
  }
  const dtWidth = clampDevToolsWidth(full.width, requestedWidth);
  if (dtWidth <= 0) return { page: full, devtools: null };
  const pageWidth = Math.max(0, full.width - DEVTOOLS_DIVIDER_PX - dtWidth);
  return {
    page: { x: full.x, y: full.y, width: pageWidth, height: full.height },
    devtools: { x: full.x + pageWidth + DEVTOOLS_DIVIDER_PX, y: full.y, width: dtWidth, height: full.height },
  };
}

/** Forward DevTools toggle, Cmd+W tab close, and window-level shell chords from focused DevTools; leave other DevTools shortcuts intact. */
export function shouldForwardDevToolsAction(action: BrowserInputAction): boolean {
  if (action.kind === "devtools" || action.kind === "close-tab") return true;
  return action.kind === "host" && FORWARDED_DEVTOOLS_HOST_COMMANDS.has(action.command);
}
