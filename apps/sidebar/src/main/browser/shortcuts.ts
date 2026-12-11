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
