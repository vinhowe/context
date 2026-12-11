import { describe, expect, it } from "vitest";

import {
  isCompactIssuesPane,
  isNarrowContainer,
  isPlainEscape,
  isSettingsShortcut,
  isSidebarToggleShortcut,
  ISSUES_SPLIT_BREAKPOINT,
  loadSidebarCollapsed,
  mainRegionForView,
  saveSidebarCollapsed,
  SIDEBAR_COLLAPSED_KEY,
  SIDEBAR_DRAWER_BREAKPOINT,
  type SidebarKeyInput,
  type StorageLike,
} from "./layout.svelte";
import { LayoutStore } from "./layout.svelte";

function memoryStorage(initial: Record<string, string> = {}): StorageLike & { data: Record<string, string> } {
  const data: Record<string, string> = { ...initial };
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

const key = (overrides: Partial<SidebarKeyInput>): SidebarKeyInput => ({
  key: "s",
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  isComposing: false,
  ...overrides,
});

describe("layout sidebar persistence", () => {
  it("defaults to open and persists collapsed state", () => {
    const storage = memoryStorage();
    expect(loadSidebarCollapsed(storage)).toBe(false);

    saveSidebarCollapsed(true, storage);
    expect(storage.data[SIDEBAR_COLLAPSED_KEY]).toBe("1");
    expect(loadSidebarCollapsed(storage)).toBe(true);

    saveSidebarCollapsed(false, storage);
    expect(storage.data[SIDEBAR_COLLAPSED_KEY]).toBe("0");
    expect(loadSidebarCollapsed(storage)).toBe(false);
  });

  it("handles legacy boolean string and missing storage gracefully", () => {
    expect(loadSidebarCollapsed(memoryStorage({ [SIDEBAR_COLLAPSED_KEY]: "true" }))).toBe(true);
    expect(loadSidebarCollapsed(null)).toBe(false);
  });
});

describe("responsive breakpoints", () => {
  it("flags narrow containers strictly below SIDEBAR_DRAWER_BREAKPOINT", () => {
    expect(isNarrowContainer(0)).toBe(false);
    expect(isNarrowContainer(680)).toBe(true);
    expect(isNarrowContainer(SIDEBAR_DRAWER_BREAKPOINT - 1)).toBe(true);
    expect(isNarrowContainer(SIDEBAR_DRAWER_BREAKPOINT)).toBe(false);
    expect(isNarrowContainer(1120)).toBe(false);
  });

  it("flags compact issues panes strictly below ISSUES_SPLIT_BREAKPOINT", () => {
    expect(isCompactIssuesPane(0)).toBe(false);
    expect(isCompactIssuesPane(680)).toBe(true);
    expect(isCompactIssuesPane(ISSUES_SPLIT_BREAKPOINT - 1)).toBe(true);
    expect(isCompactIssuesPane(ISSUES_SPLIT_BREAKPOINT)).toBe(false);
    expect(isCompactIssuesPane(880)).toBe(false);
  });
});

describe("isSidebarToggleShortcut and isPlainEscape", () => {
  it("matches Cmd+S and Ctrl+S regardless of case and leaves Cmd+B free", () => {
    expect(isSidebarToggleShortcut(key({ metaKey: true }))).toBe(true);
    expect(isSidebarToggleShortcut(key({ ctrlKey: true }))).toBe(true);
    expect(isSidebarToggleShortcut(key({ key: "S", metaKey: true }))).toBe(true);
    expect(isSidebarToggleShortcut(key({ key: "b", metaKey: true }))).toBe(false);
  });

  it("ignores unmodified s, extra modifiers, chords, and IME composition", () => {
    expect(isSidebarToggleShortcut(key({}))).toBe(false);
    expect(isSidebarToggleShortcut(key({ metaKey: true, shiftKey: true }))).toBe(false);
    expect(isSidebarToggleShortcut(key({ ctrlKey: true, altKey: true }))).toBe(false);
    expect(isSidebarToggleShortcut(key({ metaKey: true, ctrlKey: true }))).toBe(false);
    expect(isSidebarToggleShortcut(key({ metaKey: true, isComposing: true }))).toBe(false);
    expect(isSidebarToggleShortcut(key({ key: "k", metaKey: true }))).toBe(false);
  });

  it("matches Cmd+, and Ctrl+, for Settings and ignores extra modifiers", () => {
    expect(isSettingsShortcut(key({ key: ",", metaKey: true }))).toBe(true);
    expect(isSettingsShortcut(key({ key: ",", ctrlKey: true }))).toBe(true);
    expect(isSettingsShortcut(key({ key: "," }))).toBe(false);
    expect(isSettingsShortcut(key({ key: ",", metaKey: true, shiftKey: true }))).toBe(false);
    expect(isSettingsShortcut(key({ key: ",", metaKey: true, ctrlKey: true }))).toBe(false);
    expect(isSettingsShortcut(key({ key: ",", metaKey: true, isComposing: true }))).toBe(false);
  });

  it("matches only unmodified Escape", () => {
    expect(isPlainEscape(key({ key: "Escape" }))).toBe(true);
    expect(isPlainEscape(key({ key: "Escape", shiftKey: true }))).toBe(false);
    expect(isPlainEscape(key({ key: "Escape", isComposing: true }))).toBe(false);
    expect(isPlainEscape(key({ key: "a" }))).toBe(false);
  });
});

describe("mainRegionForView", () => {
  it("maps each main view to its nav region", () => {
    expect(mainRegionForView("issues")).toBe("issues");
    expect(mainRegionForView("thread")).toBe("transcript");
    expect(mainRegionForView("new")).toBe("form");
  });
});

describe("LayoutStore", () => {
  it("toggles docked sidebar on desktop and persists across store instances", () => {
    const storage = memoryStorage();
    const store = new LayoutStore(storage);
    store.setViewportSizes(1120, 880);
    expect(store.narrow).toBe(false);
    expect(store.issuesCompact).toBe(false);
    expect(store.sidebarVisible).toBe(true);
    expect(store.sidebarDocked).toBe(true);
    expect(store.sidebarOverlay).toBe(false);
    expect(store.mainHasLeadingChrome).toBe(false);

    store.toggleSidebar();
    expect(store.sidebarVisible).toBe(false);
    expect(store.sidebarDocked).toBe(false);
    expect(store.mainHasLeadingChrome).toBe(true);

    const reloaded = new LayoutStore(storage);
    reloaded.setViewportSizes(1120, 1120);
    expect(reloaded.sidebarCollapsed).toBe(true);
    expect(reloaded.sidebarVisible).toBe(false);
  });

  it("switches to overlay drawer when narrow without overwriting desktop collapse preference", () => {
    const storage = memoryStorage();
    const store = new LayoutStore(storage);
    store.setViewportSizes(680, 680);

    expect(store.narrow).toBe(true);
    expect(store.issuesCompact).toBe(true);
    expect(store.sidebarVisible).toBe(false);
    expect(store.sidebarDocked).toBe(false);
    expect(store.sidebarOverlay).toBe(false);
    expect(store.mainHasLeadingChrome).toBe(true);

    store.toggleSidebar();
    expect(store.drawerOpen).toBe(true);
    expect(store.sidebarVisible).toBe(true);
    expect(store.sidebarOverlay).toBe(true);
    expect(store.sidebarDocked).toBe(false);
    // Desktop preference in storage remains untouched.
    expect(storage.data[SIDEBAR_COLLAPSED_KEY]).toBeUndefined();

    // Expanding window back to desktop closes the drawer and restores docked sidebar.
    store.setViewportSizes(1120, 880);
    expect(store.narrow).toBe(false);
    expect(store.drawerOpen).toBe(false);
    expect(store.sidebarDocked).toBe(true);
    expect(store.sidebarOverlay).toBe(false);
  });
});
