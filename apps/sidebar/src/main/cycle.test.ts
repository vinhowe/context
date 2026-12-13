import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTROL_FLAG, OPTION_FLAG, type NativeWM } from "./wm.js";

const registeredShortcuts = new Map<string, () => void>();

vi.mock("electron", () => ({
  globalShortcut: {
    register: vi.fn((accel: string, cb: () => void) => {
      registeredShortcuts.set(accel, cb);
      return true;
    }),
    unregister: vi.fn((accel: string) => {
      registeredShortcuts.delete(accel);
    }),
  },
}));

const { Cycle } = await import("./cycle.js");

function makeHarness(initialFlags = 0) {
  let flags = initialFlags;
  const native = {
    modifierFlags: () => flags,
  } as unknown as NativeWM;

  const sidebarSent: { channel: string; payload: unknown }[] = [];
  const contextSent: { channel: string; payload: unknown }[] = [];
  let contextFocused = true;

  const sidebar = {
    reveal: vi.fn(),
    transient: () => false,
    hasKeyboard: () => false,
    win: { hide: vi.fn() },
    push: (channel: string, payload: unknown) => sidebarSent.push({ channel, payload }),
  };

  const context = {
    baseWindow: () => ({ isFocused: () => contextFocused }),
    send: (channel: string, payload: unknown) => contextSent.push({ channel, payload }),
  };

  const cycle = new Cycle(sidebar as never, native);
  cycle.attachContext(context as never);

  return {
    cycle,
    sidebar,
    sidebarSent,
    contextSent,
    setFlags: (next: number) => {
      flags = next;
    },
    setContextFocused: (focused: boolean) => {
      contextFocused = focused;
    },
  };
}

describe("Cycle hardware modifier switcher", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    registeredShortcuts.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("drives Ctrl+Tab via CONTROL_FLAG polling and commits on hardware Control release", () => {
    const h = makeHarness(CONTROL_FLAG);

    h.cycle.stepControl(1);
    h.cycle.stepControl(1);
    h.cycle.stepControl(-1);
    expect(h.cycle.active).toBe(true);
    expect(h.contextSent).toEqual([
      { channel: "win:task-cycle", payload: { phase: "start", delta: 1 } },
      { channel: "win:task-cycle", payload: { phase: "step", delta: 1 } },
      { channel: "win:task-cycle", payload: { phase: "step", delta: -1 } },
    ]);

    // Still holding Control does not commit.
    vi.advanceTimersByTime(60);
    expect(h.cycle.active).toBe(true);

    // Releasing Control commits immediately on the next poll tick.
    h.setFlags(0);
    vi.advanceTimersByTime(25);
    expect(h.cycle.active).toBe(false);
    expect(h.contextSent.at(-1)).toEqual({ channel: "win:task-cycle", payload: { phase: "commit" } });
  });

  it("drives Option+Tab via OPTION_FLAG polling and cancels prior Ctrl+Tab if switched mid-hold", () => {
    const h = makeHarness(CONTROL_FLAG | OPTION_FLAG);

    h.cycle.stepControl(1);
    h.cycle.step(1);
    expect(h.contextSent).toEqual([
      { channel: "win:task-cycle", payload: { phase: "start", delta: 1 } },
      { channel: "win:task-cycle", payload: { phase: "cancel" } },
      { channel: "win:cycle", payload: { phase: "start", delta: 1 } },
    ]);

    h.setFlags(0);
    vi.advanceTimersByTime(25);
    expect(h.contextSent.at(-1)).toEqual({ channel: "win:cycle", payload: { phase: "commit" } });
  });

  it("stops polling silently on clear() so click/Enter commits never double-commit on modifier release", () => {
    const h = makeHarness(CONTROL_FLAG);
    h.cycle.stepControl(1);
    expect(h.cycle.active).toBe(true);

    h.cycle.clear();
    expect(h.cycle.active).toBe(false);
    expect(registeredShortcuts.has("Escape")).toBe(false);

    h.setFlags(0);
    vi.advanceTimersByTime(100);
    expect(h.contextSent).toEqual([{ channel: "win:task-cycle", payload: { phase: "start", delta: 1 } }]);
  });

  it("cancels on Escape without committing", () => {
    const h = makeHarness(CONTROL_FLAG);
    h.cycle.stepControl(1);
    const esc = registeredShortcuts.get("Escape");
    expect(esc).toBeDefined();
    esc?.();
    expect(h.cycle.active).toBe(false);
    expect(h.contextSent).toEqual([
      { channel: "win:task-cycle", payload: { phase: "start", delta: 1 } },
      { channel: "win:task-cycle", payload: { phase: "cancel" } },
    ]);
  });
});
