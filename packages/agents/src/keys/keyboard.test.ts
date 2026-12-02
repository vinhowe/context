import { describe, expect, it } from "vitest";

import { classifyTarget, resolveShellKey, type TargetLike } from "./keyboard";
import { shellBindingsFor } from "./keymap";
import { Nav } from "./nav.svelte";
import { keyName, parseKeys, type KeyInput } from "./notation";
import { EMPTY, type Pending } from "./sequence";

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
  selectors: new Set(["[data-embedded-surface]"]),
  attrs: { "data-embedded-surface": "" },
};
const outlinerHost: FakeNode = {
  selectors: new Set(["[data-embedded-surface]"]),
  attrs: { "data-embedded-surface": "exclusive" },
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
