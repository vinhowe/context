import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isEditableShellElement,
  observeShellOverlays,
  SHELL_OVERLAY_SELECTOR,
  type ShellPresence,
} from "./shell-overlay.ts";

type Listener = (event: unknown) => void;

class StubMutationObserver {
  static lastCallback: ((records: MutationRecord[]) => void) | null = null;
  constructor(cb: (records: MutationRecord[]) => void) {
    StubMutationObserver.lastCallback = cb;
  }
  observe(): void {}
  disconnect(): void {}
}

function createFakeShellEnv() {
  const docListeners = new Map<string, Set<Listener>>();
  const winListeners = new Map<string, Set<Listener>>();
  const win = {
    addEventListener: (type: string, fn: Listener) => {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: Listener) => {
      winListeners.get(type)?.delete(fn);
    },
  };
  const doc = {
    activeElement: null as unknown,
    hasFocus: () => true,
    defaultView: win,
    addEventListener: (type: string, fn: Listener) => {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: Listener) => {
      docListeners.get(type)?.delete(fn);
    },
  };
  const querySelector = vi.fn(() => null);
  const root = {
    ownerDocument: doc,
    querySelector,
  };
  const dispatchDoc = (type: string, event: Record<string, unknown> = {}) => {
    for (const fn of [...(docListeners.get(type) ?? [])]) fn(event);
  };
  return { doc, root, querySelector, dispatchDoc };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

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

describe("observeShellOverlays", () => {
  it("defers focusout emissions off the synchronous DOM removal stack and skips after teardown", async () => {
    vi.stubGlobal("MutationObserver", StubMutationObserver);
    const { doc, root, dispatchDoc } = createFakeShellEnv();
    const input = { tagName: "INPUT" };
    doc.activeElement = input;

    const states: ShellPresence[] = [];
    const stop = observeShellOverlays((next) => states.push(next), root as unknown as HTMLElement);
    expect(states).toEqual([{ overlayOpen: false, inputFocused: true }]);

    // Simulate Svelte removing the focused element synchronously inside remove_effect_dom.
    doc.activeElement = null;
    dispatchDoc("focusout", { target: input, relatedTarget: null });
    // Must NOT emit synchronously during focusout (would throw Svelte state_unsafe_mutation).
    expect(states).toEqual([{ overlayOpen: false, inputFocused: true }]);

    await new Promise<void>((resolve) => queueMicrotask(resolve));
    expect(states).toEqual([
      { overlayOpen: false, inputFocused: true },
      { overlayOpen: false, inputFocused: false },
    ]);

    // Refocus, then fire focusout and immediately dispose before microtask drains.
    doc.activeElement = input;
    dispatchDoc("focusin", { target: input });
    expect(states.at(-1)).toEqual({ overlayOpen: false, inputFocused: true });

    doc.activeElement = null;
    dispatchDoc("focusout", { target: input, relatedTarget: null });
    stop();
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    expect(states).toHaveLength(3);
  });

  it("does not flicker inputFocused when focus moves directly between two editable inputs", async () => {
    vi.stubGlobal("MutationObserver", StubMutationObserver);
    const { doc, root, dispatchDoc } = createFakeShellEnv();
    const inputA = { tagName: "INPUT" };
    const inputB = { tagName: "TEXTAREA" };
    doc.activeElement = inputA;

    const states: ShellPresence[] = [];
    const stop = observeShellOverlays((next) => states.push(next), root as unknown as HTMLElement);
    doc.activeElement = inputB;
    dispatchDoc("focusout", { target: inputA, relatedTarget: inputB });
    dispatchDoc("focusin", { target: inputB });
    await new Promise<void>((resolve) => queueMicrotask(resolve));

    expect(states).toEqual([{ overlayOpen: false, inputFocused: true }]);
    stop();
  });

  it("skips full-document querySelector scans for routine text/non-overlay childList churn", () => {
    vi.stubGlobal("MutationObserver", StubMutationObserver);
    const { root, querySelector } = createFakeShellEnv();
    const stop = observeShellOverlays(() => undefined, root as unknown as HTMLElement);
    expect(querySelector).toHaveBeenCalledTimes(1);

    const textNode = { nodeType: 3 } as unknown as Node;
    const plainSpan = {
      nodeType: 1,
      matches: () => false,
      querySelector: () => null,
    } as unknown as Node;
    StubMutationObserver.lastCallback?.([
      { type: "childList", addedNodes: [textNode, plainSpan], removedNodes: [] } as unknown as MutationRecord,
    ]);
    // Must NOT rescan root on routine CodeMirror/transcript DOM churn.
    expect(querySelector).toHaveBeenCalledTimes(1);

    const modalEl = {
      nodeType: 1,
      matches: () => true,
      querySelector: () => null,
    } as unknown as Node;
    StubMutationObserver.lastCallback?.([
      { type: "childList", addedNodes: [modalEl], removedNodes: [] } as unknown as MutationRecord,
    ]);
    expect(querySelector).toHaveBeenCalledTimes(2);
    stop();
  });
});
