import { describe, expect, it } from "vitest";

import { plain } from "./copy";
import type { SidebarThreadEntry } from "./sidebarSections";
import type { EnvironmentId, ThreadId, ThreadShell } from "./t3";
import {
  buildThreadMenuItems,
  clampMenuPosition,
  menuKeyIntent,
  normalizeThreadTitle,
  stepMenuIndex,
} from "./threadContextMenu";

const makeEntry = (opts: { archived?: boolean; branch?: string | null; title?: string } = {}): SidebarThreadEntry => ({
  key: "env-1/thread-1",
  environmentId: "env-1" as EnvironmentId,
  archived: opts.archived ?? false,
  thread: {
    id: "thread-1" as ThreadId,
    title: opts.title ?? "Fix sidebar",
    branch: opts.branch ?? null,
  } as unknown as ThreadShell,
});

describe("buildThreadMenuItems", () => {
  it("builds active thread items without branch", () => {
    const items = buildThreadMenuItems(makeEntry());
    expect(items.map((item) => item.id)).toEqual(["rename", "archive", "copyId", "delete"]);
    expect(items.map((item) => plain(item.label))).toEqual(["Rename", "Archive", "Copy thread ID", "Delete"]);
    expect(items[2]?.separatorBefore).toBe(true);
    expect(items[3]?.destructive).toBe(true);
    expect(plain(items[3]!.confirmLabel!)).toBe("Confirm delete");
  });

  it("includes Copy branch when thread has a branch", () => {
    const items = buildThreadMenuItems(makeEntry({ branch: "wt/context-menu" }));
    expect(items.map((item) => item.id)).toEqual(["rename", "archive", "copyBranch", "copyId", "delete"]);
    expect(items[2]?.separatorBefore).toBe(true);
    expect(items[3]?.separatorBefore).toBe(false);
  });

  it("shows Restore instead of Archive for archived threads", () => {
    const items = buildThreadMenuItems(makeEntry({ archived: true }));
    expect(items.map((item) => item.id)).toEqual(["rename", "unarchive", "copyId", "delete"]);
    expect(plain(items[1]!.label)).toBe("Restore");
  });
});

describe("clampMenuPosition", () => {
  const viewport = { width: 1280, height: 800 };
  const menu = { width: 180, height: 160 };

  it("keeps the menu at the click point when there is room", () => {
    expect(clampMenuPosition({ x: 120, y: 140 }, menu, viewport)).toEqual({ x: 120, y: 140 });
  });

  it("flips left and up when near the bottom-right viewport edge", () => {
    expect(clampMenuPosition({ x: 1240, y: 760 }, menu, viewport)).toEqual({ x: 1060, y: 600 });
  });

  it("clamps to the margin on tiny viewports", () => {
    expect(clampMenuPosition({ x: 5, y: 5 }, menu, { width: 200, height: 180 })).toEqual({ x: 8, y: 8 });
  });
});

describe("normalizeThreadTitle", () => {
  it("trims whitespace and rejects empty or unchanged titles", () => {
    expect(normalizeThreadTitle("  New title  ", "Old title")).toBe("New title");
    expect(normalizeThreadTitle("   ", "Old title")).toBeNull();
    expect(normalizeThreadTitle("  Old title ", "Old title")).toBeNull();
  });
});

describe("stepMenuIndex", () => {
  it("wraps around in both directions", () => {
    expect(stepMenuIndex(0, 4, 1)).toBe(1);
    expect(stepMenuIndex(3, 4, 1)).toBe(0);
    expect(stepMenuIndex(0, 4, -1)).toBe(3);
    expect(stepMenuIndex(0, 0, 1)).toBe(0);
  });
});

describe("menuKeyIntent", () => {
  const key = (k: string, mods: { ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean } = {}) =>
    menuKeyIntent({ key: k, ctrlKey: false, altKey: false, metaKey: false, ...mods });

  it("maps vim, arrow, ctrl, and activation keys", () => {
    expect(key("j")).toBe("next");
    expect(key("ArrowDown")).toBe("next");
    expect(key("n", { ctrlKey: true })).toBe("next");
    expect(key("k")).toBe("prev");
    expect(key("ArrowUp")).toBe("prev");
    expect(key("p", { ctrlKey: true })).toBe("prev");
    expect(key("Home")).toBe("first");
    expect(key("End")).toBe("last");
    expect(key("Enter")).toBe("activate");
    expect(key(" ")).toBe("activate");
    expect(key("Escape")).toBe("close");
    expect(key("j", { metaKey: true })).toBeNull();
    expect(key("x")).toBeNull();
  });
});
