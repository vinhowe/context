/**
 * Responsive breakpoints, sidebar collapse persistence, global shortcut detection,
 * and reactive layout state for `@context/agents`.
 */
import { hasBlockingModal, isEditingTarget } from "@context/ui/keys";
import { defaultLocalStorage, readStorage, writeStorage, type StorageLike } from "@context/ui/storage";
import type { Region } from "../keys/keymap";

export const SIDEBAR_COLLAPSED_KEY = "agents.sidebar.collapsed";
export const SIDEBAR_DRAWER_BREAKPOINT = 860;
export const ISSUES_SPLIT_BREAKPOINT = 760;

export type { StorageLike };

export type SidebarKeyInput = Pick<
  KeyboardEvent,
  "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "isComposing"
>;

export function isNarrowContainer(width: number): boolean {
  return width > 0 && width < SIDEBAR_DRAWER_BREAKPOINT;
}

export function isCompactIssuesPane(width: number): boolean {
  return width > 0 && width < ISSUES_SPLIT_BREAKPOINT;
}

export function loadSidebarCollapsed(storage: StorageLike | null = defaultLocalStorage()): boolean {
  const raw = readStorage(SIDEBAR_COLLAPSED_KEY, storage);
  return raw === "1" || raw === "true";
}

export function saveSidebarCollapsed(collapsed: boolean, storage: StorageLike | null = defaultLocalStorage()): void {
  writeStorage(SIDEBAR_COLLAPSED_KEY, collapsed ? "1" : "0", storage);
}

export function isSidebarToggleShortcut(event: SidebarKeyInput): boolean {
  if (event.isComposing || event.altKey || event.shiftKey) return false;
  if (event.key.toLowerCase() !== "s") return false;
  return (event.metaKey && !event.ctrlKey) || (event.ctrlKey && !event.metaKey);
}

export function isSettingsShortcut(event: SidebarKeyInput): boolean {
  if (event.isComposing || event.altKey || event.shiftKey) return false;
  if (event.key !== ",") return false;
  return (event.metaKey && !event.ctrlKey) || (event.ctrlKey && !event.metaKey);
}

export function isPlainEscape(event: SidebarKeyInput): boolean {
  return (
    !event.isComposing && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.key === "Escape"
  );
}

export function mainRegionForView(
  view: "new" | "providers" | "thread" | "issues" | "outliner" | "canvas" | "browser" | "extensions",
): Region {
  if (view === "issues") return "issues";
  if (view === "providers") return "providers";
  if (view === "thread") return "transcript";
  return "form";
}

export class LayoutStore {
  readonly #storage: StorageLike | null | undefined;
  sidebarCollapsed = $state(false);
  containerWidth = $state(0);
  mainWidth = $state(0);
  drawerOpen = $state(false);

  constructor(storage?: StorageLike | null) {
    this.#storage = storage;
    this.sidebarCollapsed = loadSidebarCollapsed(storage);
  }

  get narrow(): boolean {
    return isNarrowContainer(this.containerWidth);
  }

  get issuesCompact(): boolean {
    return isCompactIssuesPane(this.mainWidth);
  }

  get sidebarVisible(): boolean {
    return this.narrow ? this.drawerOpen : !this.sidebarCollapsed;
  }

  get sidebarDocked(): boolean {
    return !this.narrow && !this.sidebarCollapsed;
  }

  get sidebarOverlay(): boolean {
    return this.narrow && this.drawerOpen;
  }

  get mainHasLeadingChrome(): boolean {
    return !this.sidebarDocked;
  }

  setViewportSizes(containerWidth: number, mainWidth: number): void {
    const wasNarrow = isNarrowContainer(this.containerWidth);
    const nowNarrow = isNarrowContainer(containerWidth);
    this.containerWidth = containerWidth;
    this.mainWidth = mainWidth;
    if (wasNarrow && !nowNarrow) this.drawerOpen = false;
  }

  setSidebarCollapsed(collapsed: boolean): void {
    this.sidebarCollapsed = collapsed;
    saveSidebarCollapsed(collapsed, this.#storage);
  }

  closeDrawer(): void {
    this.drawerOpen = false;
  }

  toggleSidebar(): void {
    if (this.narrow) {
      this.drawerOpen = !this.drawerOpen;
      return;
    }
    this.setSidebarCollapsed(!this.sidebarCollapsed);
  }
}

export const layout = new LayoutStore();

export function observeLayoutSizes(rootEl: HTMLElement, mainEl: HTMLElement): () => void {
  const sync = () => {
    const containerWidth = rootEl.clientWidth || window.innerWidth;
    const mainWidth = mainEl.clientWidth || containerWidth;
    layout.setViewportSizes(containerWidth, mainWidth);
  };
  sync();
  if (typeof ResizeObserver === "undefined") {
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }
  const observer = new ResizeObserver(sync);
  observer.observe(rootEl);
  observer.observe(mainEl);
  return () => observer.disconnect();
}

export interface LayoutKeyOptions {
  readonly onToggleSidebar: () => void;
  readonly onOpenSettings?: () => void;
  readonly onEscapeDrawer?: () => boolean;
}

export function startEscapeListener(canHandle: () => boolean, onEscape: () => void): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (!isPlainEscape(event) || event.defaultPrevented || event.repeat) return;
    if (isEditingTarget(event.target) || hasBlockingModal()) return;
    if (!canHandle()) return;
    event.preventDefault();
    event.stopPropagation();
    onEscape();
  };
  window.addEventListener("keydown", onKeyDown, true);
  return () => window.removeEventListener("keydown", onKeyDown, true);
}

export function startLayoutKeys(opts: LayoutKeyOptions): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.repeat || document.querySelector("[data-dev-shield]") !== null) return;
    if (isSidebarToggleShortcut(event)) {
      event.preventDefault();
      event.stopPropagation();
      opts.onToggleSidebar();
    } else if (opts.onOpenSettings && isSettingsShortcut(event)) {
      event.preventDefault();
      event.stopPropagation();
      opts.onOpenSettings();
    }
  };
  window.addEventListener("keydown", onKeyDown, true);
  const stopEscape = opts.onEscapeDrawer ? startEscapeListener(opts.onEscapeDrawer, () => undefined) : undefined;
  return () => {
    window.removeEventListener("keydown", onKeyDown, true);
    stopEscape?.();
  };
}
