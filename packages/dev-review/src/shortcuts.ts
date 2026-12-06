/**
 * Keyboard shortcuts for the dev-review overlay.
 *
 * Uses `Ctrl+Shift` (`⌃⇧` on macOS) strictly outside editable fields rather than `Option+Shift`,
 * because macOS uses `Option` / `Option+Shift` for character entry (`Í`, `ˆ`, `˜`, etc.) and
 * `Ctrl+Shift` inside text inputs can map to Cocoa selection commands (e.g. `⌃⇧N`).
 */

import { isEditingTarget } from "@context/ui/keys";

export { isEditingTarget as isEditableTarget };

type OverlayAction = "inspect" | "quick" | "region";

const CODE_ACTIONS: Readonly<Record<string, OverlayAction>> = {
  KeyI: "inspect",
  KeyN: "quick",
  KeyS: "region",
};

const KEY_ACTIONS: Readonly<Record<string, OverlayAction>> = {
  i: "inspect",
  n: "quick",
  s: "region",
};

export function resolveOverlayShortcut(e: KeyboardEvent): OverlayAction | null {
  if (e.isComposing || isEditingTarget(e.target)) return null;
  if (!e.ctrlKey || !e.shiftKey || e.metaKey || e.altKey) return null;
  return CODE_ACTIONS[e.code] ?? KEY_ACTIONS[e.key.toLowerCase()] ?? null;
}

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.userAgent);

export function overlayShortcutLabel(key: "I" | "N" | "S"): string {
  return isMac ? `⌃⇧${key}` : `Ctrl+Shift+${key}`;
}
