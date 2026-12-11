import { afterEach, describe, expect, it, vi } from "vitest";

import { classifyTarget, resolveShellKey, startKeyboard, type TargetLike } from "./keyboard";
import { shellBindingsFor } from "./keymap";
import { nav, Nav } from "./nav.svelte";
import { keyName, parseKeys, type KeyInput } from "@context/ui/keys";
import { EMPTY, type Pending } from "@context/ui/keys";

interface FakeNode {
  readonly selectors: ReadonlySet<string>;
  readonly attrs?: Readonly<Record<string, string>>;
  readonly parent?: FakeNode;
}

/** Minimal ancestor-matching target stub for testing `classifyTarget` in pure Node. */
function targetOf(node: FakeNode): TargetLike {
  return {
    closest(selectorList: string) {
      const wanted = selectorList.split(",").map((s) => s.trim());
      let cur: FakeNode | undefined = node;
      while (cur) {
        for (const sel of wanted) {
          if (cur.selectors.has(sel)) {
            const attrs = cur.attrs ?? {};
            return { getAttribute: (name: string) => attrs[name] ?? null };
          }
        }
        cur = cur.parent;
      }
      return null;
    },
  };
}

const canvasHost: FakeNode = {
  selectors: new Set(["[data-key-scope]"]),
  attrs: { "data-key-scope": "shell" },
};
const outlinerHost: FakeNode = {
  selectors: new Set(["[data-key-scope]"]),
  attrs: { "data-key-scope": "exclusive" },
};

const press = (key: string, mods: Partial<KeyInput> = {}): KeyInput => ({
  key,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  shiftKey: false,
  isComposing: false,
  ...mods,
});

describe("classifyTarget", () => {
  it("routes normal Agents chrome and null targets to the app", () => {
    expect(classifyTarget(null)).toBe("app");
    expect(classifyTarget(targetOf({ selectors: new Set(["[data-app-root]"]) }))).toBe("app");
    expect(classifyTarget(targetOf({ selectors: new Set(["[data-dev-pill]"]) }))).toBe("app");
  });

  it("routes embedded Canvas host and its buttons to shell-chord delegation", () => {
    expect(classifyTarget(targetOf(canvasHost))).toBe("shell");
    expect(classifyTarget(targetOf({ selectors: new Set(["button"]), parent: canvasHost }))).toBe("shell");
  });

  it("treats exclusive embedded surfaces (Outliner) as foreign so their own g-chords stay intact", () => {
    expect(classifyTarget(targetOf(outlinerHost))).toBe("foreign");
    expect(classifyTarget(targetOf({ selectors: new Set(["div"]), parent: outlinerHost }))).toBe("foreign");
  });

  it.each([
    [".cm-editor"],
    ["input"],
    ["textarea"],
    ["select"],
    ['[contenteditable="true"]'],
    ["dialog[open]"],
    ["[data-modal-dialog]"],
    ["[data-form-dialog]"],
    ["[data-widget-id]"],
    ['[role="application"]'],
    ["[data-dev-overlay]:not([data-dev-pill])"],
  ])("treats %s inside Canvas as foreign so typing, modals, and live widgets never trigger shell chords", (sel) => {
    const insideCanvas = targetOf({ selectors: new Set([sel]), parent: canvasHost });
    expect(classifyTarget(insideCanvas)).toBe("foreign");
  });
});

describe("resolveShellKey (Canvas shell chord routing)", () => {
  const shell = shellBindingsFor(false, true, true);

  function feed(keys: string) {
    let pending: Pending = EMPTY;
    const steps = [];
    for (const key of parseKeys(keys)) {
      const outcome = resolveShellKey(shell, pending, key);
      steps.push(outcome);
      pending = outcome.pending;
    }
    return steps;
  }

  it.each([
    ["gi", "goIssues"],
    ["gv", "goVerify"],
    ["gn", "newThread"],
    ["go", "goOutliner"],
    ["gc", "goCanvas"],
  ])("dispatches %s -> %s while consuming both keys so Canvas never sees the second key", (chord, expectedAction) => {
    const [first, second] = feed(chord);
    expect(first).toEqual({ consumed: true, pending: { count: "", keys: ["g"] } });
    expect(second).toEqual({ consumed: true, pending: EMPTY, action: expectedAction, repeat: false });
  });

  it("dispatches go -> exit when embedded with onExit instead of outliner", () => {
    const exitShell = shellBindingsFor(true, false, true);
    const first = resolveShellKey(exitShell, EMPTY, "g");
    const second = resolveShellKey(exitShell, first.pending, "o");
    expect(second).toEqual({ consumed: true, pending: EMPTY, action: "exit", repeat: false });
  });

  it("opens help on ? in Canvas", () => {
    expect(resolveShellKey(shell, EMPTY, "?")).toEqual({
      consumed: true,
      pending: EMPTY,
      action: "help",
      repeat: false,
    });
  });

  it("cancels a pending g chord on Esc and drops unrecognized second keys without leaking them to Canvas", () => {
    const [g1, esc] = feed("g<Esc>");
    expect(g1?.consumed).toBe(true);
    expect(esc).toEqual({ consumed: true, pending: EMPTY });

    const [g2, bad] = feed("gx");
    expect(g2?.consumed).toBe(true);
    expect(bad).toEqual({ consumed: true, pending: EMPTY });
  });

  it("passes every Canvas-owned tool, preset, selection, zoom, and modifier key through untouched", () => {
    const canvasKeys = [
      "v",
      "h",
      "t",
      "p",
      "e",
      "l",
      "a",
      "x",
      "s",
      "S",
      "E",
      "0",
      "1",
      "2",
      "3",
      "[",
      "]",
      "=",
      "+",
      "-",
      "<Space>",
      "<Tab>",
      "<S-Tab>",
      "<C-c>",
      "<C-g>",
      "<C-z>",
      "<Esc>",
      "<BS>",
      "<Del>",
      "<CR>",
      "<Up>",
      "<Down>",
      "<Left>",
      "<Right>",
    ];
    for (const key of canvasKeys) {
      expect(resolveShellKey(shell, EMPTY, key), `Canvas key ${key} must not be consumed`).toEqual({
        consumed: false,
        pending: EMPTY,
      });
    }
    // Cmd+G / Cmd+Shift+G (Group/Ungroup) are ignored by keyName before shell routing even runs.
    expect(keyName(press("g", { metaKey: true }))).toBeNull();
    expect(keyName(press("G", { metaKey: true, shiftKey: true }))).toBeNull();
  });
});

describe("Nav surface focus restoration", () => {
  it("returns focus to the active embedded surface on leaveEditor and focuses root on focusRoot", () => {
    const nav = new Nav();
    const events: string[] = [];
    nav.attach({ focus: () => events.push("root") } as unknown as HTMLElement);

    let surfaceActive = true;
    const stop = nav.registerSurfaceFocus(() => {
      if (!surfaceActive) return false;
      events.push("surface");
      return true;
    });

    nav.leaveEditor();
    nav.focusRoot();
    surfaceActive = false;
    nav.leaveEditor();
    stop();
    surfaceActive = true;
    nav.leaveEditor();

    expect(events).toEqual(["surface", "root", "root", "root"]);
  });
});

class FakeElement {
  readonly selectors: ReadonlySet<string>;
  readonly attrs: Readonly<Record<string, string>>;
  readonly parent: FakeElement | undefined;
  readonly focusCalls: (FocusOptions | undefined)[] = [];

  constructor(node: { selectors?: Iterable<string>; attrs?: Readonly<Record<string, string>>; parent?: FakeElement }) {
    this.selectors = new Set(node.selectors ?? []);
    this.attrs = node.attrs ?? {};
    this.parent = node.parent;
  }

  closest(selectorList: string): { getAttribute(name: string): string | null } | null {
    const wanted = selectorList.split(",").map((s) => s.trim());
    return FakeElement.matchAncestor(this, wanted);
  }

  private static matchAncestor(
    start: FakeElement | undefined,
    wanted: readonly string[],
  ): { getAttribute(name: string): string | null } | null {
    for (let cur = start; cur; cur = cur.parent) {
      for (const sel of wanted) {
        if (cur.selectors.has(sel)) {
          const attrs = cur.attrs;
          return { getAttribute: (name: string) => attrs[name] ?? null };
        }
      }
    }
    return null;
  }

  focus(options?: FocusOptions): void {
    this.focusCalls.push(options);
  }
}

interface FakeWindowHarness {
  readonly root: FakeElement;
  activeElement: FakeElement | null;
  selectedText: string;
  blockingModal: boolean;
  dispatch(type: string, event?: Record<string, unknown>): void;
  listenerCount(): number;
}

function installDomHarness(): FakeWindowHarness {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const root = new FakeElement({ selectors: ["[data-app-root]"] });
  const harness: FakeWindowHarness = {
    root,
    activeElement: root,
    selectedText: "",
    blockingModal: false,
    dispatch(type, event = {}) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
    },
    listenerCount() {
      let total = 0;
      for (const set of listeners.values()) total += set.size;
      return total;
    },
  };

  vi.stubGlobal("Element", FakeElement);
  vi.stubGlobal("document", {
    get activeElement() {
      return harness.activeElement;
    },
    querySelector: () => (harness.blockingModal ? {} : null),
  });
  vi.stubGlobal("window", {
    addEventListener(type: string, fn: (event: unknown) => void) {
      const set = listeners.get(type) ?? new Set<(event: unknown) => void>();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener(type: string, fn: (event: unknown) => void) {
      listeners.get(type)?.delete(fn);
    },
    getSelection: () => ({
      isCollapsed: harness.selectedText.length === 0,
      toString: () => harness.selectedText,
    }),
  });
  return harness;
}

describe("startKeyboard focus and pointer-drag deferral", () => {
  let stop: (() => void) | null = null;

  afterEach(() => {
    stop?.();
    stop = null;
    nav.pending = EMPTY;
    nav.held = false;
    vi.unstubAllGlobals();
  });

  it("synchronously returns keyboard focusin on app controls to root", () => {
    const dom = installDomHarness();
    stop = startKeyboard(dom.root as unknown as HTMLElement);
    const link = new FakeElement({ selectors: ["a"] });
    dom.activeElement = link;

    dom.dispatch("focusin", { target: link });

    expect(dom.root.focusCalls).toEqual([{ preventScroll: true }]);
  });

  it("defers focus return during a pointer press and restores focus to root on click release when nothing is selected", () => {
    const dom = installDomHarness();
    stop = startKeyboard(dom.root as unknown as HTMLElement);
    const button = new FakeElement({ selectors: ["button"] });
    nav.pending = { count: "", keys: ["g"] };

    dom.dispatch("pointerdown");
    expect(nav.pending).toEqual(EMPTY);

    dom.activeElement = button;
    dom.dispatch("focusin", { target: button });
    expect(dom.root.focusCalls).toEqual([]);

    dom.dispatch("pointerup");
    expect(dom.root.focusCalls).toEqual([{ preventScroll: true }]);
  });

  it("preserves text selection drags started on a link or focusable descendant without stealing focus on release", () => {
    const dom = installDomHarness();
    stop = startKeyboard(dom.root as unknown as HTMLElement);
    const link = new FakeElement({ selectors: ["a"] });

    dom.dispatch("pointerdown");
    dom.activeElement = link;
    dom.dispatch("focusin", { target: link });
    expect(dom.root.focusCalls).toEqual([]);

    dom.selectedText = "selected link text";
    dom.dispatch("pointerup");
    expect(dom.root.focusCalls).toEqual([]);
  });

  it("does not steal focus when pointer press lands in a foreign editor", () => {
    const dom = installDomHarness();
    stop = startKeyboard(dom.root as unknown as HTMLElement);
    const editor = new FakeElement({ selectors: [".cm-editor"] });
    nav.held = true;
    nav.pending = { count: "", keys: ["g"] };

    dom.dispatch("pointerdown");
    dom.activeElement = editor;
    dom.dispatch("focusin", { target: editor });
    dom.dispatch("pointerup");

    expect(nav.held).toBe(false);
    expect(nav.pending).toEqual(EMPTY);
    expect(dom.root.focusCalls).toEqual([]);
  });

  it("clears pointer state on blur and pointercancel so later keyboard focus returns to root", () => {
    const dom = installDomHarness();
    stop = startKeyboard(dom.root as unknown as HTMLElement);
    const link = new FakeElement({ selectors: ["a"] });

    dom.dispatch("pointerdown");
    dom.dispatch("blur");
    dom.activeElement = link;
    dom.dispatch("focusin", { target: link });
    expect(dom.root.focusCalls).toEqual([{ preventScroll: true }]);

    dom.dispatch("pointerdown");
    dom.dispatch("focusin", { target: link });
    dom.dispatch("pointercancel");
    expect(dom.root.focusCalls).toEqual([{ preventScroll: true }, { preventScroll: true }]);

    stop();
    stop = null;
    expect(dom.listenerCount()).toBe(0);
  });
});
