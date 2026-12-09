import { describe, expect, it } from "vitest";
import { DEVTOOLS_DIVIDER_PX } from "../../shared/browser-ipc.js";
import { computeSplitBounds, shouldForwardDevToolsAction } from "./devtools.js";

describe("computeSplitBounds", () => {
  const full = { x: 240, y: 52, width: 1000, height: 700 };

  it("returns full page bounds when DevTools is closed or in HTML fullscreen", () => {
    expect(computeSplitBounds(full, false, undefined, false)).toEqual({ page: full, devtools: null });
    expect(computeSplitBounds(full, true, 420, true)).toEqual({ page: full, devtools: null });
  });

  it("splits viewport into page + divider + docked right DevTools using default ratio", () => {
    const split = computeSplitBounds(full, true, undefined, false);
    expect(split.devtools).not.toBeNull();
    expect(split.page.x).toBe(240);
    expect(split.page.height).toBe(700);
    expect(split.devtools?.width).toBe(420);
    expect(split.page.width + DEVTOOLS_DIVIDER_PX + (split.devtools?.width ?? 0)).toBe(full.width);
    expect(split.devtools?.x).toBe(split.page.x + split.page.width + DEVTOOLS_DIVIDER_PX);
  });

  it("clamps requested DevTools width to keep both page and DevTools usable", () => {
    const tooWide = computeSplitBounds(full, true, 950, false);
    expect(tooWide.page.width).toBe(240);
    expect(tooWide.devtools?.width).toBe(1000 - DEVTOOLS_DIVIDER_PX - 240);

    const tooNarrow = computeSplitBounds(full, true, 80, false);
    expect(tooNarrow.devtools?.width).toBe(260);
    expect(tooNarrow.page.width).toBe(1000 - DEVTOOLS_DIVIDER_PX - 260);
  });

  it("handles narrow viewports gracefully without negative widths", () => {
    const narrow = computeSplitBounds({ x: 0, y: 0, width: 300, height: 500 }, true, 400, false);
    expect(narrow.page.width).toBeGreaterThan(0);
    expect(narrow.devtools?.width).toBeGreaterThan(0);
    expect(narrow.page.width + DEVTOOLS_DIVIDER_PX + (narrow.devtools?.width ?? 0)).toBe(300);
  });
});

describe("shouldForwardDevToolsAction", () => {
  it("forwards DevTools toggle, Cmd+W tab close, and window-level host chords only", () => {
    expect(shouldForwardDevToolsAction({ kind: "devtools" })).toBe(true);
    expect(shouldForwardDevToolsAction({ kind: "close-tab" })).toBe(true);
    expect(shouldForwardDevToolsAction({ kind: "host", command: "open-command-bar", focusHost: true })).toBe(true);
    expect(shouldForwardDevToolsAction({ kind: "host", command: "toggle-sidebar", focusHost: false })).toBe(true);
    expect(shouldForwardDevToolsAction({ kind: "host", command: "toggle-find", focusHost: true })).toBe(false);
    expect(shouldForwardDevToolsAction({ kind: "reload", ignoreCache: false })).toBe(false);
  });
});
