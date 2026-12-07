import { describe, expect, it } from "vitest";

import { editorKeyAction, type EditorKeyInput, type EditorKeyState } from "./editorKeys";

const key = (k: string, mods: Partial<EditorKeyInput> = {}): EditorKeyInput => ({
  key: k,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  repeat: false,
  isComposing: false,
  ...mods,
});

const state = (overrides: Partial<EditorKeyState> = {}): EditorKeyState => ({
  singleLine: false,
  insertMode: true,
  idleNormal: false,
  hasAlternate: false,
  ...overrides,
});

describe("editorKeyAction", () => {
  it("inserts a newline on regular Enter and Shift+Enter in multiline insert mode", () => {
    expect(editorKeyAction(key("Enter"), state())).toBe("newline");
    expect(editorKeyAction(key("Enter", { shiftKey: true }), state())).toBe("newline");
  });

  it("lets vim handle regular Enter in multiline normal mode without sending", () => {
    expect(editorKeyAction(key("Enter"), state({ insertMode: false, idleNormal: true }))).toBe("pass");
    expect(editorKeyAction(key("Enter", { shiftKey: true }), state({ insertMode: false, idleNormal: true }))).toBe(
      "pass",
    );
  });

  it("submits on Cmd+Enter and Ctrl+Enter in insert, idle normal, visual, or pending vim modes", () => {
    expect(editorKeyAction(key("Enter", { metaKey: true }), state())).toBe("submit");
    expect(editorKeyAction(key("Enter", { ctrlKey: true }), state())).toBe("submit");
    expect(editorKeyAction(key("Enter", { metaKey: true }), state({ insertMode: false, idleNormal: true }))).toBe(
      "submit",
    );
    expect(editorKeyAction(key("Enter", { metaKey: true }), state({ insertMode: false, idleNormal: false }))).toBe(
      "submit",
    );
    expect(editorKeyAction(key("Enter", { ctrlKey: true }), state({ insertMode: false, idleNormal: false }))).toBe(
      "submit",
    );
    expect(editorKeyAction(key("Enter", { metaKey: true, repeat: true }), state())).toBe("consume");
  });

  it("triggers alternate submit on Cmd+Shift+Enter / Ctrl+Shift+Enter when available", () => {
    expect(editorKeyAction(key("Enter", { metaKey: true, shiftKey: true }), state({ hasAlternate: true }))).toBe(
      "submitAlternate",
    );
    expect(editorKeyAction(key("Enter", { ctrlKey: true, shiftKey: true }), state({ hasAlternate: true }))).toBe(
      "submitAlternate",
    );
    expect(editorKeyAction(key("Enter", { metaKey: true, shiftKey: true }), state({ hasAlternate: false }))).toBe(
      "submit",
    );
  });

  it("keeps Enter submitting in single-line editors", () => {
    expect(editorKeyAction(key("Enter"), state({ singleLine: true }))).toBe("submit");
    expect(editorKeyAction(key("Enter", { shiftKey: true }), state({ singleLine: true }))).toBe("submit");
    expect(editorKeyAction(key("Enter"), state({ singleLine: true, insertMode: false, idleNormal: true }))).toBe(
      "submit",
    );
  });

  it("leaves on Escape only from idle normal mode and consumes Tab", () => {
    expect(editorKeyAction(key("Escape"), state({ insertMode: false, idleNormal: true }))).toBe("leave");
    expect(editorKeyAction(key("[", { ctrlKey: true }), state({ insertMode: false, idleNormal: true }))).toBe("leave");
    expect(editorKeyAction(key("Escape"), state({ insertMode: true, idleNormal: false }))).toBe("pass");
    expect(editorKeyAction(key("Tab"), state())).toBe("consume");
    expect(editorKeyAction(key("Tab", { shiftKey: true }), state())).toBe("consume");
  });

  it("passes keys through while an IME is composing", () => {
    expect(editorKeyAction(key("Enter", { isComposing: true }), state())).toBe("pass");
    expect(editorKeyAction(key("Enter", { keyCode: 229 }), state())).toBe("pass");
    expect(editorKeyAction(key("Enter"), state({ editorComposing: true }))).toBe("pass");
  });
});
