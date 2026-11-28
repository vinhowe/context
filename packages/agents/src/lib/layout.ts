/**
 * Pure helpers for Agents sidebar collapse persistence, global toggle shortcut detection,
 * and focus handoff when the sidebar hides.
 */
import type { Region } from "../keys/keymap";

export const SIDEBAR_COLLAPSED_KEY = "agents.sidebar.collapsed";

export type StorageLike = Pick<Storage, "getItem" | "setItem">;

export type SidebarKeyInput = Pick<
  KeyboardEvent,
  "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "isComposing"
>;

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** Read the persisted desktop sidebar collapsed preference (default: open). */
export function loadSidebarCollapsed(storage: StorageLike | null = defaultStorage()): boolean {
  if (!storage) return false;
  try {
    const raw = storage.getItem(SIDEBAR_COLLAPSED_KEY);
    return raw === "1" || raw === "true";
  } catch {
    return false;
  }
}

/** Persist the desktop sidebar collapsed preference. */
export function saveSidebarCollapsed(collapsed: boolean, storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? "1" : "0");
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
}

/** Matches Cmd+B (macOS) or Ctrl+B (Linux/Windows/non-chorded), ignoring IME and other modifiers. */
export function isSidebarToggleShortcut(event: SidebarKeyInput): boolean {
  if (event.isComposing || event.altKey || event.shiftKey) return false;
  if (event.key.toLowerCase() !== "b") return false;
  return (event.metaKey && !event.ctrlKey) || (event.ctrlKey && !event.metaKey);
}

/** Main-pane nav region to focus when the sidebar closes while holding keyboard focus. */
export function mainRegionForView(view: "new" | "thread" | "issues"): Region {
  if (view === "issues") return "issues";
  if (view === "thread") return "transcript";
  return "form";
}
