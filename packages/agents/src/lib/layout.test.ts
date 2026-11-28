import { describe, expect, it } from "vitest";

import {
  isSidebarToggleShortcut,
  loadSidebarCollapsed,
  mainRegionForView,
  saveSidebarCollapsed,
  SIDEBAR_COLLAPSED_KEY,
  type SidebarKeyInput,
  type StorageLike,
} from "./layout";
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
  key: "b",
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

describe("isSidebarToggleShortcut", () => {
  it("matches Cmd+B and Ctrl+B regardless of case", () => {
    expect(isSidebarToggleShortcut(key({ metaKey: true }))).toBe(true);
    expect(isSidebarToggleShortcut(key({ ctrlKey: true }))).toBe(true);
    expect(isSidebarToggleShortcut(key({ key: "B", metaKey: true }))).toBe(true);
  });

  it("ignores unmodified b, extra modifiers, chords, and IME composition", () => {
    expect(isSidebarToggleShortcut(key({}))).toBe(false);
    expect(isSidebarToggleShortcut(key({ metaKey: true, shiftKey: true }))).toBe(false);
    expect(isSidebarToggleShortcut(key({ ctrlKey: true, altKey: true }))).toBe(false);
    expect(isSidebarToggleShortcut(key({ metaKey: true, ctrlKey: true }))).toBe(false);
    expect(isSidebarToggleShortcut(key({ metaKey: true, isComposing: true }))).toBe(false);
    expect(isSidebarToggleShortcut(key({ key: "k", metaKey: true }))).toBe(false);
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
  it("toggles sidebar and persists across store instances", () => {
    const storage = memoryStorage();
    const store = new LayoutStore(storage);
    expect(store.sidebarVisible).toBe(true);
    expect(store.sidebarDocked).toBe(true);
    expect(store.mainHasLeadingChrome).toBe(false);

    store.toggleSidebar();
    expect(store.sidebarVisible).toBe(false);
    expect(store.sidebarDocked).toBe(false);
    expect(store.mainHasLeadingChrome).toBe(true);

    const reloaded = new LayoutStore(storage);
    expect(reloaded.sidebarCollapsed).toBe(true);
    expect(reloaded.sidebarVisible).toBe(false);
  });
});
