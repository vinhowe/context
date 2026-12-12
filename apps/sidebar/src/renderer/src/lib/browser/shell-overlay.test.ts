import { describe, expect, it } from "vitest";
import { isEditableShellElement, SHELL_OVERLAY_SELECTOR } from "./shell-overlay.ts";

describe("SHELL_OVERLAY_SELECTOR", () => {
  it("matches blocking modals, shell overlays, shields, and dev-review surfaces while ignoring non-blocking HUDs", () => {
    expect(SHELL_OVERLAY_SELECTOR).toContain("[data-modal-dialog]");
    expect(SHELL_OVERLAY_SELECTOR).toContain("[data-form-dialog]");
    expect(SHELL_OVERLAY_SELECTOR).toContain('[data-key-scope="overlay"]');
    expect(SHELL_OVERLAY_SELECTOR).toContain("[data-sidebar-backdrop]");
    expect(SHELL_OVERLAY_SELECTOR).toContain("[data-dev-shield]");
    expect(SHELL_OVERLAY_SELECTOR).toContain("[data-dev-overlay]:not([data-dev-pill]):not([data-dev-nonblocking])");
    expect(SHELL_OVERLAY_SELECTOR).toContain("dialog[open]");
  });
});

describe("isEditableShellElement", () => {
  it("detects shell inputs, textareas, selects, and contenteditable controls while ignoring plain elements", () => {
    expect(isEditableShellElement({ tagName: "INPUT" } as unknown as EventTarget)).toBe(true);
    expect(isEditableShellElement({ tagName: "TEXTAREA" } as unknown as EventTarget)).toBe(true);
    expect(isEditableShellElement({ tagName: "SELECT" } as unknown as EventTarget)).toBe(true);
    expect(isEditableShellElement({ tagName: "DIV", isContentEditable: true } as unknown as EventTarget)).toBe(true);
    expect(isEditableShellElement({ tagName: "BUTTON" } as unknown as EventTarget)).toBe(false);
    expect(isEditableShellElement({ tagName: "DIV", isContentEditable: false } as unknown as EventTarget)).toBe(false);
    expect(isEditableShellElement(null)).toBe(false);
  });
});
