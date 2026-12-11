import { describe, expect, it } from "vitest";
import { isCloseTabInput, isCloseWindowInput, matchBrowserInput, type BrowserInputKey } from "./shortcuts.js";

function key(overrides: Partial<BrowserInputKey> & { key: string }): BrowserInputKey {
  return {
    type: "keyDown",
    code: "",
    meta: false,
    control: false,
    alt: false,
    shift: false,
    isAutoRepeat: false,
    ...overrides,
  };
}

describe("matchBrowserInput", () => {
  it("routes Arc shell chords (Cmd+T, Cmd+S, Cmd+L, Cmd+F, Cmd+J, Cmd+Shift+P, Ctrl+Tab) on macOS", () => {
    expect(matchBrowserInput(key({ key: "t", meta: true }), "darwin")).toEqual({
      kind: "host",
      command: "open-command-bar",
      focusHost: true,
    });
    expect(matchBrowserInput(key({ key: "s", meta: true }), "darwin")).toEqual({
      kind: "host",
      command: "toggle-sidebar",
      focusHost: false,
    });
    expect(matchBrowserInput(key({ key: "l", meta: true }), "darwin")).toEqual({
      kind: "host",
      command: "focus-address",
      focusHost: true,
    });
    expect(matchBrowserInput(key({ key: "f", meta: true }), "darwin")).toEqual({
      kind: "host",
      command: "toggle-find",
      focusHost: true,
    });
    expect(matchBrowserInput(key({ key: "g", meta: true }), "darwin")).toEqual({
      kind: "host",
      command: "find-next",
      focusHost: false,
    });
    expect(matchBrowserInput(key({ key: "G", code: "KeyG", meta: true, shift: true }), "darwin")).toEqual({
      kind: "host",
      command: "find-prev",
      focusHost: false,
    });
    expect(matchBrowserInput(key({ key: "e", meta: true }), "darwin")).toEqual({
      kind: "host",
      command: "find-use-selection",
      focusHost: false,
    });
    expect(matchBrowserInput(key({ key: "j", meta: true }), "darwin")).toEqual({
      kind: "host",
      command: "open-downloads",
      focusHost: false,
    });
    expect(matchBrowserInput(key({ key: "l", code: "KeyL", meta: true, alt: true }), "darwin")).toEqual({
      kind: "host",
      command: "open-downloads",
      focusHost: false,
    });
    expect(matchBrowserInput(key({ key: "P", code: "KeyP", meta: true, shift: true }), "darwin")).toEqual({
      kind: "host",
      command: "toggle-pin",
      focusHost: false,
    });
    expect(matchBrowserInput(key({ key: "Tab", control: true }), "darwin")).toEqual({
      kind: "host",
      command: "mru-next",
      focusHost: true,
    });
    expect(matchBrowserInput(key({ key: "Tab", control: true, shift: true }), "darwin")).toEqual({
      kind: "host",
      command: "mru-prev",
      focusHost: true,
    });
  });

  it("leaves Cmd+K and Cmd+B completely free for web apps", () => {
    expect(matchBrowserInput(key({ key: "k", meta: true }), "darwin")).toBeNull();
    expect(matchBrowserInput(key({ key: "b", meta: true }), "darwin")).toBeNull();
    expect(matchBrowserInput(key({ key: "k", control: true }), "linux")).toBeNull();
    expect(matchBrowserInput(key({ key: "b", control: true }), "linux")).toBeNull();
  });

  it("routes Arc tab, navigation, zoom, save, copy-url, print, and DevTools chords", () => {
    expect(matchBrowserInput(key({ key: "w", meta: true }), "darwin")).toEqual({ kind: "close-tab" });
    expect(matchBrowserInput(key({ key: "d", meta: true }), "darwin")).toEqual({ kind: "toggle-pin-tab" });
    expect(matchBrowserInput(key({ key: "T", code: "KeyT", meta: true, shift: true }), "darwin")).toEqual({
      kind: "reopen-tab",
    });
    expect(matchBrowserInput(key({ key: "S", code: "KeyS", meta: true, shift: true }), "darwin")).toEqual({
      kind: "save-page",
    });
    expect(matchBrowserInput(key({ key: "C", code: "KeyC", meta: true, shift: true }), "darwin")).toEqual({
      kind: "copy-url",
    });
    expect(matchBrowserInput(key({ key: "r", meta: true }), "darwin")).toEqual({ kind: "reload", ignoreCache: false });
    expect(matchBrowserInput(key({ key: "R", code: "KeyR", meta: true, shift: true }), "darwin")).toEqual({
      kind: "reload",
      ignoreCache: true,
    });
    expect(matchBrowserInput(key({ key: "[", meta: true }), "darwin")).toEqual({ kind: "nav", action: "back" });
    expect(matchBrowserInput(key({ key: "]", meta: true }), "darwin")).toEqual({ kind: "nav", action: "forward" });
    expect(matchBrowserInput(key({ key: "ArrowUp", code: "ArrowUp", meta: true, alt: true }), "darwin")).toEqual({
      kind: "step-tab",
      delta: -1,
    });
    expect(matchBrowserInput(key({ key: "ArrowDown", code: "ArrowDown", meta: true, alt: true }), "darwin")).toEqual({
      kind: "step-tab",
      delta: 1,
    });
    expect(matchBrowserInput(key({ key: "1", meta: true }), "darwin")).toEqual({ kind: "jump-tab", index: 0 });
    expect(matchBrowserInput(key({ key: "9", meta: true }), "darwin")).toEqual({ kind: "jump-tab", index: 8 });
    expect(matchBrowserInput(key({ key: "i", code: "KeyI", meta: true, alt: true }), "darwin")).toEqual({
      kind: "devtools",
    });
    expect(matchBrowserInput(key({ key: "=", meta: true }), "darwin")).toEqual({ kind: "zoom", delta: "in" });
    expect(matchBrowserInput(key({ key: "+", code: "Equal", meta: true, shift: true }), "darwin")).toEqual({
      kind: "zoom",
      delta: "in",
    });
    expect(matchBrowserInput(key({ key: "-", meta: true }), "darwin")).toEqual({ kind: "zoom", delta: "out" });
    expect(matchBrowserInput(key({ key: "0", meta: true }), "darwin")).toEqual({ kind: "zoom", delta: "reset" });
    expect(matchBrowserInput(key({ key: "p", meta: true }), "darwin")).toEqual({ kind: "print" });
    expect(matchBrowserInput(key({ key: "ArrowLeft", meta: true }), "darwin")).toEqual({
      kind: "nav-if-not-editable",
      action: "back",
    });
    expect(matchBrowserInput(key({ key: "ArrowRight", meta: true }), "darwin")).toEqual({
      kind: "nav-if-not-editable",
      action: "forward",
    });
    expect(matchBrowserInput(key({ key: "ArrowLeft", alt: true }), "linux")).toEqual({
      kind: "nav-if-not-editable",
      action: "back",
    });
    expect(matchBrowserInput(key({ key: "ArrowLeft", meta: true, alt: true }), "darwin")).toEqual({
      kind: "step-tab",
      delta: -1,
    });
    expect(matchBrowserInput(key({ key: "}", code: "BracketRight", meta: true, shift: true }), "darwin")).toEqual({
      kind: "step-tab",
      delta: 1,
    });
    expect(matchBrowserInput(key({ key: "y", meta: true }), "darwin")).toEqual({ kind: "open-history" });
    expect(matchBrowserInput(key({ key: "u", code: "KeyU", meta: true, alt: true }), "darwin")).toEqual({
      kind: "view-source",
    });
    expect(matchBrowserInput(key({ key: "j", code: "KeyJ", meta: true, alt: true }), "darwin")).toEqual({
      kind: "devtools",
    });
    expect(matchBrowserInput(key({ key: "Escape" }), "darwin")).toEqual({ kind: "stop-load" });
  });

  it("ignores keyUp events, respects platform primary modifier, and throttles auto-repeat except zoom", () => {
    expect(matchBrowserInput(key({ type: "keyUp", key: "t", meta: true }), "darwin")).toBeNull();
    expect(matchBrowserInput(key({ key: "t", control: true }), "darwin")).toBeNull();
    expect(matchBrowserInput(key({ key: "t", control: true }), "linux")).toEqual({
      kind: "host",
      command: "open-command-bar",
      focusHost: true,
    });
    expect(matchBrowserInput(key({ key: "w", meta: true, isAutoRepeat: true }), "darwin")).toBeNull();
    expect(matchBrowserInput(key({ key: "=", meta: true, isAutoRepeat: true }), "darwin")).toEqual({
      kind: "zoom",
      delta: "in",
    });
  });

  it("matches Cmd+W / Ctrl+W including auto-repeat so OS File->Close never closes the window", () => {
    expect(isCloseTabInput(key({ key: "w", meta: true }), "darwin")).toBe(true);
    expect(isCloseTabInput(key({ key: "W", meta: true, isAutoRepeat: true }), "darwin")).toBe(true);
    expect(isCloseTabInput(key({ key: "w", meta: true, shift: true }), "darwin")).toBe(false);
    expect(isCloseTabInput(key({ key: "w", control: true }), "darwin")).toBe(false);
    expect(isCloseTabInput(key({ key: "w", control: true, isAutoRepeat: true }), "linux")).toBe(true);
    expect(isCloseTabInput(key({ type: "keyUp", key: "w", meta: true }), "darwin")).toBe(false);
  });

  it("matches Cmd+Shift+W / Ctrl+Shift+W as the explicit VS Code Close Window chord", () => {
    expect(isCloseWindowInput(key({ key: "W", meta: true, shift: true }), "darwin")).toBe(true);
    expect(isCloseWindowInput(key({ key: "w", meta: true }), "darwin")).toBe(false);
    expect(isCloseWindowInput(key({ key: "W", control: true, shift: true }), "linux")).toBe(true);
    expect(isCloseWindowInput(key({ type: "keyUp", key: "W", meta: true, shift: true }), "darwin")).toBe(false);
  });
});
