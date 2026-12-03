import { describe, expect, it, vi } from "vitest";
import type { Display } from "electron";

vi.mock("electron", () => ({
  screen: { getPrimaryDisplay: vi.fn() },
}));

const { PANEL_INSET, computeLayout, widened } = await import("./wm.js");

function makeDisplay(workArea: Display["workArea"]): Display {
  return { id: 1, workArea } as Display;
}

describe("sidebar floating panel geometry", () => {
  const display = makeDisplay({ x: 0, y: 25, width: 1728, height: 1092 });

  it("insets the right-side panel uniformly while reserving strip + gap from usable", () => {
    const layout = computeLayout(display, "right", 300);
    expect(layout.panel).toEqual({
      x: 1728 - PANEL_INSET - 300,
      y: 25 + PANEL_INSET,
      width: 300,
      height: 1092 - 2 * PANEL_INSET,
    });
    expect(layout.strip).toEqual({
      x: 1728 - (300 + 2 * PANEL_INSET),
      y: 25,
      width: 300 + 2 * PANEL_INSET,
      height: 1092,
    });
    expect(layout.usable).toEqual({
      x: 0,
      y: 25,
      width: 1728 - (300 + 2 * PANEL_INSET),
      height: 1092,
    });
    expect(layout.panel.x - (layout.usable.x + layout.usable.width)).toBe(PANEL_INSET);
  });

  it("insets the left-side panel symmetrically", () => {
    const layout = computeLayout(display, "left", 300);
    expect(layout.panel).toEqual({
      x: PANEL_INSET,
      y: 25 + PANEL_INSET,
      width: 300,
      height: 1092 - 2 * PANEL_INSET,
    });
    expect(layout.strip).toEqual({ x: 0, y: 25, width: 300 + 2 * PANEL_INSET, height: 1092 });
    expect(layout.usable.x).toBe(300 + 2 * PANEL_INSET);
    expect(layout.usable.x - (layout.panel.x + layout.panel.width)).toBe(PANEL_INSET);
  });

  it("widens multi-column panels away from the outer edge while keeping top/bottom/outer inset", () => {
    const right = computeLayout(display, "right", 300);
    expect(widened(right.panel, "right", 2)).toEqual({
      x: right.panel.x - 300,
      y: right.panel.y,
      width: 600,
      height: right.panel.height,
    });

    const left = computeLayout(display, "left", 300);
    expect(widened(left.panel, "left", 2)).toEqual({
      x: left.panel.x,
      y: left.panel.y,
      width: 600,
      height: left.panel.height,
    });
  });
});
