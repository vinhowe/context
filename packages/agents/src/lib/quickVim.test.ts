import { describe, expect, it } from "vitest";

import { revealElement } from "../keys/reveal";
import {
  deletePrevWord,
  describeQuickPending,
  initialQuickVimState,
  QUICK_HALF_PAGE,
  stepQuickVim,
  type QuickKeyEvent,
  type QuickVimState,
} from "./quickVim";
import { isQuickSwitchTrigger } from "./switcherKeys";

const key = (k: string, mods: Partial<QuickKeyEvent> = {}): QuickKeyEvent => ({
  key: k,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  shiftKey: false,
  isComposing: false,
  repeat: false,
  ...mods,
});

function runKeys(start: QuickVimState, events: readonly QuickKeyEvent[], rowCount = 20) {
  let state = start;
  let last = stepQuickVim(state, events[0]!, rowCount);
  if ("state" in last) state = last.state;
  for (let i = 1; i < events.length; i++) {
    last = stepQuickVim(state, events[i]!, rowCount);
    if ("state" in last) state = last.state;
  }
  return { state, last };
}

describe("quickVim insert mode", () => {
  it("moves with Ctrl+J/K, Ctrl+N/P, arrows, Tab/Shift+Tab, and PageUp/PageDown/Ctrl+D", () => {
    const start = initialQuickVimState(1);
    const { state } = runKeys(start, [
      key("j", { ctrlKey: true }),
      key("n", { ctrlKey: true }),
      key("ArrowDown"),
      key("Tab"),
      key("k", { ctrlKey: true }),
      key("p", { ctrlKey: true }),
      key("Tab", { shiftKey: true }),
    ]);
    expect(state.mode).toBe("insert");
    expect(state.selected).toBe(2);

    const paged = runKeys(state, [key("d", { ctrlKey: true })], 20);
    expect(paged.state.selected).toBe(2 + QUICK_HALF_PAGE);

    const back = runKeys(paged.state, [key("PageUp")], 20);
    expect(back.state.selected).toBe(2);
  });

  it("clamps movement at list boundaries and handles empty lists safely", () => {
    const top = runKeys(initialQuickVimState(0), [key("k", { ctrlKey: true })], 5);
    expect(top.state.selected).toBe(0);
    const bottom = runKeys(initialQuickVimState(4), [key("j", { ctrlKey: true })], 5);
    expect(bottom.state.selected).toBe(4);
    const empty = stepQuickVim(initialQuickVimState(0), key("Enter"), 0);
    expect(empty.kind).toBe("handled");
  });

  it("switches to normal mode on Escape or Ctrl+[, closes on Ctrl+C, and edits query on Ctrl+U/Ctrl+W", () => {
    const esc = stepQuickVim(initialQuickVimState(2), key("Escape"), 10);
    expect(esc).toEqual({
      kind: "handled",
      state: { mode: "normal", selected: 2, count: "", pendingG: false },
    });

    const ctrlBracket = stepQuickVim(initialQuickVimState(2), key("[", { ctrlKey: true }), 10);
    expect(ctrlBracket).toEqual(esc);

    expect(stepQuickVim(initialQuickVimState(0), key("c", { ctrlKey: true }), 10)).toEqual({ kind: "close" });
    expect(stepQuickVim(initialQuickVimState(3), key("u", { ctrlKey: true }), 10)).toMatchObject({
      kind: "clearQuery",
      focus: true,
    });
    expect(stepQuickVim(initialQuickVimState(3), key("w", { ctrlKey: true }), 10)).toMatchObject({
      kind: "deleteWord",
    });
    expect(deletePrevWord("fix sidebar layout")).toBe("fix sidebar ");
    expect(deletePrevWord("fix sidebar ")).toBe("fix ");
    expect(deletePrevWord("solo")).toBe("");
  });

  it("lets printable typing pass through to the input and chooses on non-repeat Enter", () => {
    expect(stepQuickVim(initialQuickVimState(0), key("j"), 10)).toEqual({ kind: "pass" });
    expect(stepQuickVim(initialQuickVimState(0), key("Backspace"), 10)).toEqual({ kind: "pass" });
    expect(stepQuickVim(initialQuickVimState(3), key("Enter"), 10)).toEqual({ kind: "choose", index: 3 });
    expect(stepQuickVim(initialQuickVimState(3), key("Enter", { repeat: true }), 10).kind).toBe("handled");
  });
});

describe("quickVim normal mode", () => {
  const normal = (selected = 0): QuickVimState => ({ mode: "normal", selected, count: "", pendingG: false });

  it("navigates with j/k, counts, gg, G, Home/End, Ctrl+D/U, and Ctrl+E/Y", () => {
    const moved = runKeys(normal(1), [key("j"), key("3"), key("j"), key("2"), key("k")], 20);
    expect(moved.state.selected).toBe(3);

    const toBottom = runKeys(moved.state, [key("G", { shiftKey: true })], 20);
    expect(toBottom.state.selected).toBe(19);

    const halfUp = runKeys(toBottom.state, [key("u", { ctrlKey: true })], 20);
    expect(halfUp.state.selected).toBe(19 - QUICK_HALF_PAGE);

    const pending = stepQuickVim(halfUp.state, key("g"), 20);
    expect(pending.kind).toBe("handled");
    if (pending.kind === "handled") expect(describeQuickPending(pending.state)).toBe("g");

    const toTop = runKeys(halfUp.state, [key("g"), key("g")], 20);
    expect(toTop.state.selected).toBe(0);

    const lineJump = runKeys(toTop.state, [key("5"), key("G", { shiftKey: true })], 20);
    expect(lineJump.state.selected).toBe(4);

    const halfDown = runKeys(lineJump.state, [key("d", { ctrlKey: true }), key("e", { ctrlKey: true })], 20);
    expect(halfDown.state.selected).toBe(4 + QUICK_HALF_PAGE + 1);
  });

  it("opens on Enter, l, or o; returns to insert on /, i, a, I, c; clears on x", () => {
    expect(stepQuickVim(normal(4), key("Enter"), 10)).toEqual({ kind: "choose", index: 4 });
    expect(stepQuickVim(normal(4), key("l"), 10)).toEqual({ kind: "choose", index: 4 });
    expect(stepQuickVim(normal(4), key("o"), 10)).toEqual({ kind: "choose", index: 4 });

    expect(stepQuickVim(normal(4), key("/"), 10)).toEqual({
      kind: "focusInput",
      caret: "end",
      state: { mode: "insert", selected: 4, count: "", pendingG: false },
    });
    expect(stepQuickVim(normal(4), key("I", { shiftKey: true }), 10)).toMatchObject({
      kind: "focusInput",
      caret: "start",
    });
    expect(stepQuickVim(normal(4), key("c"), 10)).toEqual({
      kind: "clearQuery",
      focus: true,
      state: { mode: "insert", selected: 0, count: "", pendingG: false },
    });
    expect(stepQuickVim(normal(4), key("x"), 10)).toEqual({
      kind: "clearQuery",
      focus: false,
      state: { mode: "normal", selected: 0, count: "", pendingG: false },
    });
  });

  it("cancels pending counts on Esc, closes on idle Esc or q, and swallows stray keys", () => {
    const withCount = runKeys(normal(2), [key("3")], 10);
    expect(describeQuickPending(withCount.state)).toBe("3");

    const cancelCount = stepQuickVim(withCount.state, key("Escape"), 10);
    expect(cancelCount).toEqual({ kind: "handled", state: normal(2) });

    expect(stepQuickVim(normal(2), key("Escape"), 10)).toEqual({ kind: "close" });
    expect(stepQuickVim(normal(2), key("q"), 10)).toEqual({ kind: "close" });

    // Stray keys in normal mode are swallowed rather than passed through.
    expect(stepQuickVim(normal(2), key("z"), 10)).toEqual({ kind: "handled", state: normal(2) });
  });

  it("steps every repeated j/k keydown synchronously across large bursts without dropping repeats", () => {
    const downBurst = Array.from({ length: 12 }, (_, idx) => key("j", { repeat: idx > 0 }));
    const afterDown = runKeys(normal(0), downBurst, 20);
    expect(afterDown.state.selected).toBe(12);

    const upBurst = Array.from({ length: 5 }, (_, idx) => key("k", { repeat: idx > 0 }));
    const afterUp = runKeys(afterDown.state, upBurst, 20);
    expect(afterUp.state.selected).toBe(7);
  });
});

describe("revealElement", () => {
  const rect = (top: number, height: number): DOMRect => ({
    top,
    bottom: top + height,
    height,
    left: 0,
    right: 100,
    width: 100,
    x: 0,
    y: top,
    toJSON: () => ({}),
  });

  it("adjusts scrollTop synchronously to reveal out-of-view rows without touching visible ones", () => {
    const scroller = { scrollTop: 50, getBoundingClientRect: () => rect(100, 200) } as unknown as HTMLElement;
    const below = { getBoundingClientRect: () => rect(320, 28) } as unknown as HTMLElement;
    revealElement(scroller, below, 6);
    expect(scroller.scrollTop).toBe(50 + (348 - 300 + 6));

    const visible = { getBoundingClientRect: () => rect(150, 28) } as unknown as HTMLElement;
    const before = scroller.scrollTop;
    revealElement(scroller, visible, 6);
    expect(scroller.scrollTop).toBe(before);

    const above = { getBoundingClientRect: () => rect(80, 28) } as unknown as HTMLElement;
    revealElement(scroller, above, 6);
    expect(scroller.scrollTop).toBe(before + (80 - 100 - 6));
  });
});

describe("isQuickSwitchTrigger", () => {
  const event = (mods: Partial<KeyboardEvent> = {}) =>
    ({
      key: "t",
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      target: null,
      ...mods,
    }) as KeyboardEvent;

  it("allows Cmd+T everywhere, but never lets Ctrl+T hijack an open picker or switcher", () => {
    expect(isQuickSwitchTrigger(event({ metaKey: true }), true, true)).toBe(true);
    expect(isQuickSwitchTrigger(event({ metaKey: true }), false, true)).toBe(true);
    expect(isQuickSwitchTrigger(event({ ctrlKey: true }), false, false)).toBe(true);
    expect(isQuickSwitchTrigger(event({ ctrlKey: true }), true, false)).toBe(true);
    expect(isQuickSwitchTrigger(event({ ctrlKey: true }), false, true)).toBe(false);
    expect(isQuickSwitchTrigger(event({ ctrlKey: true }), true, true)).toBe(false);
    expect(isQuickSwitchTrigger(event({ key: "k", metaKey: true }), true, false)).toBe(false);
  });
});
