/**
 * Reactive layout state for `@context/agents`: collapsible sidebar preference and global
 * Cmd+B / Ctrl+B listener captured ahead of editors and vim navigation.
 */
import { isSidebarToggleShortcut, loadSidebarCollapsed, saveSidebarCollapsed, type StorageLike } from "./layout";

export class LayoutStore {
  readonly #storage: StorageLike | null | undefined;
  sidebarCollapsed = $state(false);

  constructor(storage?: StorageLike | null) {
    this.#storage = storage;
    this.sidebarCollapsed = loadSidebarCollapsed(storage);
  }

  /** Whether the sidebar is currently rendered on screen. */
  get sidebarVisible(): boolean {
    return !this.sidebarCollapsed;
  }

  /** Whether the sidebar occupies the docked left grid column. */
  get sidebarDocked(): boolean {
    return !this.sidebarCollapsed;
  }

  /** True when the main pane reaches the left window edge (needs macOS traffic-light clearance + toggle). */
  get mainHasLeadingChrome(): boolean {
    return !this.sidebarDocked;
  }

  setSidebarCollapsed(collapsed: boolean): void {
    this.sidebarCollapsed = collapsed;
    saveSidebarCollapsed(collapsed, this.#storage);
  }

  toggleSidebar(): void {
    this.setSidebarCollapsed(!this.sidebarCollapsed);
  }
}

export const layout = new LayoutStore();

/** Capture-phase Cmd+B / Ctrl+B listener so toggling works even when an editor is focused. */
export function startLayoutKeys(onToggleSidebar: () => void): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.repeat || document.querySelector("[data-dev-shield]") !== null) return;
    if (!isSidebarToggleShortcut(event)) return;
    event.preventDefault();
    event.stopPropagation();
    onToggleSidebar();
  };
  window.addEventListener("keydown", onKeyDown, true);
  return () => window.removeEventListener("keydown", onKeyDown, true);
}
