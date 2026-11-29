/**
 * Reactive layout state for `@context/agents`: collapsible sidebar preference, responsive
 * overlay drawer and single-pane issues breakpoints, and global Cmd+B / Ctrl+B / Esc handling.
 */
import {
  isCompactIssuesPane,
  isNarrowContainer,
  isPlainEscape,
  isSidebarToggleShortcut,
  loadSidebarCollapsed,
  saveSidebarCollapsed,
  type StorageLike,
} from "./layout";

const EDITING_SELECTOR = '.cm-editor, input, textarea, select, [contenteditable="true"]';
const BLOCKING_MODAL_SELECTOR = "[data-dev-shield], [data-modal-dialog]";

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

  /** True when the window is narrow enough that the sidebar acts as an overlay drawer. */
  get narrow(): boolean {
    return isNarrowContainer(this.containerWidth);
  }

  /** True when the main pane should render Issues as single-pane master-detail instead of a split. */
  get issuesCompact(): boolean {
    return isCompactIssuesPane(this.mainWidth);
  }

  /** Whether the sidebar is currently rendered on screen (docked or as an overlay drawer). */
  get sidebarVisible(): boolean {
    return this.narrow ? this.drawerOpen : !this.sidebarCollapsed;
  }

  /** Whether the sidebar occupies the docked left grid column. */
  get sidebarDocked(): boolean {
    return !this.narrow && !this.sidebarCollapsed;
  }

  /** Whether the sidebar is currently rendered as a backdrop-dimmed overlay drawer. */
  get sidebarOverlay(): boolean {
    return this.narrow && this.drawerOpen;
  }

  /** True when the main pane reaches the left window edge (needs macOS traffic-light clearance + toggle). */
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

/** Observe container and main-pane widths to drive responsive sidebar and Issues layouts. */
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
  readonly onEscapeDrawer?: () => boolean;
}

function targetInInput(target: EventTarget | null): boolean {
  return typeof Element !== "undefined" && target instanceof Element && target.closest(EDITING_SELECTOR) !== null;
}

/** Capture-phase plain-Escape listener gated on no active input, modal, or dev-review shield. */
export function startEscapeListener(canHandle: () => boolean, onEscape: () => void): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (!isPlainEscape(event) || event.defaultPrevented || event.repeat) return;
    if (targetInInput(event.target) || document.querySelector(BLOCKING_MODAL_SELECTOR) !== null) return;
    if (!canHandle()) return;
    event.preventDefault();
    event.stopPropagation();
    onEscape();
  };
  window.addEventListener("keydown", onKeyDown, true);
  return () => window.removeEventListener("keydown", onKeyDown, true);
}

/** Capture-phase Cmd+B / Ctrl+B listener (works even in editors) plus Esc to close the overlay drawer. */
export function startLayoutKeys(opts: LayoutKeyOptions): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.repeat || document.querySelector("[data-dev-shield]") !== null) return;
    if (isSidebarToggleShortcut(event)) {
      event.preventDefault();
      event.stopPropagation();
      opts.onToggleSidebar();
    }
  };
  window.addEventListener("keydown", onKeyDown, true);
  const stopEscape = opts.onEscapeDrawer ? startEscapeListener(opts.onEscapeDrawer, () => undefined) : undefined;
  return () => {
    window.removeEventListener("keydown", onKeyDown, true);
    stopEscape?.();
  };
}
