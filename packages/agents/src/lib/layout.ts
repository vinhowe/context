/**
 * Pure helpers for Agents responsive breakpoints, sidebar collapse persistence, global
 * toggle shortcut detection, and focus handoff when the sidebar hides.
 */
import { defaultLocalStorage, readStorage, writeStorage, type StorageLike } from "@context/ui/storage";
import type { Region } from "../keys/keymap";

export const SIDEBAR_COLLAPSED_KEY = "agents.sidebar.collapsed";

/** Below this root container width (px), the sidebar moves from a docked column to an overlay drawer. */
export const SIDEBAR_DRAWER_BREAKPOINT = 860;

/** Below this main-pane width (px), Issues switches from 2-pane split to single-pane master-detail. */
export const ISSUES_SPLIT_BREAKPOINT = 760;

export type { StorageLike };

export type SidebarKeyInput = Pick<
  KeyboardEvent,
  "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "isComposing"
>;

/** True when a measured container width is narrower than the docked-sidebar threshold. */
export function isNarrowContainer(width: number): boolean {
  return width > 0 && width < SIDEBAR_DRAWER_BREAKPOINT;
}

/** True when a measured main-pane width is too narrow for side-by-side issue list and detail. */
export function isCompactIssuesPane(width: number): boolean {
  return width > 0 && width < ISSUES_SPLIT_BREAKPOINT;
}

/** Read the persisted desktop sidebar collapsed preference (default: open). */
export function loadSidebarCollapsed(storage: StorageLike | null = defaultLocalStorage()): boolean {
  const raw = readStorage(SIDEBAR_COLLAPSED_KEY, storage);
  return raw === "1" || raw === "true";
}

/** Persist the desktop sidebar collapsed preference. */
export function saveSidebarCollapsed(collapsed: boolean, storage: StorageLike | null = defaultLocalStorage()): void {
  writeStorage(SIDEBAR_COLLAPSED_KEY, collapsed ? "1" : "0", storage);
}

/** Matches Cmd+S (macOS) or Ctrl+S (Linux/Windows/non-chorded), ignoring IME and other modifiers (Arc style). */
export function isSidebarToggleShortcut(event: SidebarKeyInput): boolean {
  if (event.isComposing || event.altKey || event.shiftKey) return false;
  if (event.key.toLowerCase() !== "s") return false;
  return (event.metaKey && !event.ctrlKey) || (event.ctrlKey && !event.metaKey);
}

/** Matches Cmd+, (macOS) or Ctrl+, (Linux/Windows) to open Settings (Machines & providers). */
export function isSettingsShortcut(event: SidebarKeyInput): boolean {
  if (event.isComposing || event.altKey || event.shiftKey) return false;
  if (event.key !== ",") return false;
  return (event.metaKey && !event.ctrlKey) || (event.ctrlKey && !event.metaKey);
}

/** Matches a plain unmodified Escape keypress. */
export function isPlainEscape(event: SidebarKeyInput): boolean {
  return (
    !event.isComposing && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.key === "Escape"
  );
}

/** Main-pane nav region to focus when the sidebar closes while holding keyboard focus. */
export function mainRegionForView(
  view: "new" | "providers" | "thread" | "issues" | "outliner" | "canvas" | "browser" | "extensions",
): Region {
  if (view === "issues") return "issues";
  if (view === "providers") return "providers";
  if (view === "thread") return "transcript";
  return "form";
}
