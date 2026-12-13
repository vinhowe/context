import { describe, expect, it, vi } from "vitest";
import { PaneFocusRegistry } from "./pane-focus";

describe("PaneFocusRegistry", () => {
  it("invokes the registered focus handler for a mounted pane", () => {
    const reg = new PaneFocusRegistry();
    const focusA = vi.fn();
    const focusB = vi.fn();
    reg.register("pane-a", focusA);
    reg.register("pane-b", focusB);

    expect(reg.has("pane-a")).toBe(true);
    expect(reg.focus("pane-b")).toBe(true);
    expect(focusA).not.toHaveBeenCalled();
    expect(focusB).toHaveBeenCalledTimes(1);
  });

  it("queues focus for a pane that mounts next and fires once upon registration", () => {
    const reg = new PaneFocusRegistry();
    const focusNew = vi.fn();

    expect(reg.focus("pane-new")).toBe(false);
    expect(focusNew).not.toHaveBeenCalled();

    reg.register("pane-new", focusNew);
    expect(focusNew).toHaveBeenCalledTimes(1);

    // Re-registering after pending was fulfilled does not spuriously re-fire.
    const focusReplacement = vi.fn();
    reg.register("pane-new", focusReplacement);
    expect(focusReplacement).not.toHaveBeenCalled();
  });

  it("retains only the latest pending pane and honors cancelPending", () => {
    const reg = new PaneFocusRegistry();
    const focusFirst = vi.fn();
    const focusSecond = vi.fn();

    reg.focus("pane-1");
    reg.focus("pane-2");
    reg.register("pane-1", focusFirst);
    expect(focusFirst).not.toHaveBeenCalled();

    reg.cancelPending();
    reg.register("pane-2", focusSecond);
    expect(focusSecond).not.toHaveBeenCalled();
  });

  it("guards stale cleanup functions from unregistering a replaced handler", () => {
    const reg = new PaneFocusRegistry();
    const first = vi.fn();
    const second = vi.fn();
    const unregFirst = reg.register("pane-1", first);
    const unregSecond = reg.register("pane-1", second);

    unregFirst();
    expect(reg.has("pane-1")).toBe(true);
    expect(reg.focus("pane-1")).toBe(true);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);

    unregSecond();
    expect(reg.has("pane-1")).toBe(false);
    expect(reg.focus("pane-1")).toBe(false);
  });

  it("ignores null/undefined pane ids and clears pending state on clear()", () => {
    const reg = new PaneFocusRegistry();
    const focusA = vi.fn();

    reg.focus("pane-a");
    expect(reg.focus(null)).toBe(false);
    reg.register("pane-a", focusA);
    expect(focusA).not.toHaveBeenCalled();

    reg.clear();
    expect(reg.has("pane-a")).toBe(false);
  });
});
