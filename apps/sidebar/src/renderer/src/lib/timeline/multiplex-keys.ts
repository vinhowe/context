// Renderer-side keyboard matcher for workspace multiplexer pane shortcuts, mirroring
// `shared/browser-shortcuts.ts` so the exact same chords work across Chrome, Agent, Canvas, and Outliner.
import type { BrowserHostCommand } from "$shared/browser-ipc";

export type PaneCommand = Extract<BrowserHostCommand, `pane-${string}`>;

const CTRL_ALT_MAP: Readonly<Record<string, PaneCommand>> = {
  h: "pane-focus-left",
  j: "pane-focus-down",
  k: "pane-focus-up",
  l: "pane-focus-right",
  ArrowLeft: "pane-focus-left",
  ArrowDown: "pane-focus-down",
  ArrowUp: "pane-focus-up",
  ArrowRight: "pane-focus-right",
};

const PRIMARY_ALT_MAP: Readonly<Record<string, PaneCommand>> = {
  BracketLeft: "pane-focus-prev",
  BracketRight: "pane-focus-next",
  "[": "pane-focus-prev",
  "]": "pane-focus-next",
};

const PRIMARY_SHIFT_MAP: Readonly<Record<string, PaneCommand>> = {
  Backslash: "pane-split-down",
  "|": "pane-split-down",
  Enter: "pane-toggle-zoom",
  w: "pane-close",
};

const PRIMARY_PLAIN_MAP: Readonly<Record<string, PaneCommand>> = {
  Backslash: "pane-split-right",
  "\\": "pane-split-right",
};

function codeLetter(code: string): string {
  return code.startsWith("Key") && code.length === 4 ? code.slice(3).toLowerCase() : code;
}

function lookup(map: Readonly<Record<string, PaneCommand>>, event: KeyboardEvent): PaneCommand | null {
  return map[codeLetter(event.code)] ?? map[event.key] ?? map[event.key.toLowerCase()] ?? null;
}

function matchPrimary(event: KeyboardEvent): PaneCommand | null {
  if (event.altKey) return event.shiftKey ? null : lookup(PRIMARY_ALT_MAP, event);
  return event.shiftKey ? lookup(PRIMARY_SHIFT_MAP, event) : lookup(PRIMARY_PLAIN_MAP, event);
}

export function matchMultiplexKey(event: KeyboardEvent, isMac: boolean): PaneCommand | null {
  if (event.repeat) return null;
  if (event.ctrlKey && event.altKey && !event.metaKey && !event.shiftKey) return lookup(CTRL_ALT_MAP, event);
  const primary = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  return primary ? matchPrimary(event) : null;
}
