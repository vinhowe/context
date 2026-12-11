// Main-process `before-input-event` adapter over the shared browser shortcut matcher.
import { matchBrowserShortcut, type BrowserInputAction } from "../../shared/browser-shortcuts.js";

export type { BrowserInputAction };

export interface BrowserInputKey {
  readonly type: string;
  readonly key: string;
  readonly code: string;
  readonly meta: boolean;
  readonly control: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly isAutoRepeat: boolean;
}

export function matchBrowserInput(
  input: BrowserInputKey,
  platform: NodeJS.Platform = process.platform,
): BrowserInputAction | null {
  if (input.type !== "keyDown") return null;
  return matchBrowserShortcut({ ...input, repeat: input.isAutoRepeat }, platform === "darwin");
}

/** Matches Cmd+W (macOS) / Ctrl+W (other) including key-repeat so it never leaks to OS File -> Close. */
export function isCloseTabInput(input: BrowserInputKey, platform: NodeJS.Platform = process.platform): boolean {
  if (input.type !== "keyDown") return false;
  const isMac = platform === "darwin";
  const primary = isMac ? input.meta && !input.control : input.control && !input.meta;
  return primary && !input.alt && !input.shift && input.key.toLowerCase() === "w";
}

/** Matches Cmd+Shift+W (macOS) / Ctrl+Shift+W (other), VS Code's explicit Close Window chord. */
export function isCloseWindowInput(input: BrowserInputKey, platform: NodeJS.Platform = process.platform): boolean {
  if (input.type !== "keyDown") return false;
  const isMac = platform === "darwin";
  const primary = isMac ? input.meta && !input.control : input.control && !input.meta;
  return primary && !input.alt && input.shift && input.key.toLowerCase() === "w";
}
