import { describe, expect, it } from "vitest";

import * as Cursor from "./cursor";
import { initialCatalog } from "virtual:copy-catalog";

import { ALL_REGION_NAMES, BINDINGS, bindingsFor, helpFor, shellBindingsFor } from "./keymap";
import { keyName, parseKeys, type KeyInput } from "@context/ui/keys";
import { claims, EMPTY, step, type Pending } from "@context/ui/keys";

const press = (key: string, mods: Partial<KeyInput> = {}): KeyInput => ({
  key,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  shiftKey: false,
  isComposing: false,
  ...mods,
});

describe("keyName", () => {
  it("names printable keys by the character typed", () => {
    expect(keyName(press("j"))).toBe("j");
    expect(keyName(press("J", { shiftKey: true }))).toBe("J");
    expect(keyName(press("?", { shiftKey: true }))).toBe("?");
  });

  it("names special and Ctrl keys in vim notation", () => {
    expect(keyName(press("Enter"))).toBe("<CR>");
    expect(keyName(press("Escape"))).toBe("<Esc>");
    expect(keyName(press(" "))).toBe("<Space>");
    expect(keyName(press(" ", { shiftKey: true }))).toBe("<Space>");
    expect(keyName(press("Tab", { shiftKey: true }))).toBe("<S-Tab>");
    expect(keyName(press("d", { ctrlKey: true }))).toBe("<C-d>");
    expect(keyName(press("D", { ctrlKey: true, shiftKey: true }))).toBe("<C-d>");
    expect(keyName(press("[", { ctrlKey: true }))).toBe("<Esc>");
  });

  it("leaves keys that belong to the OS, the browser or an IME", () => {
    expect(keyName(press("r", { metaKey: true }))).toBeNull();
    expect(keyName(press("j", { altKey: true }))).toBeNull();
    expect(keyName(press("j", { isComposing: true }))).toBeNull();
    expect(keyName(press("Dead"))).toBeNull();
    expect(keyName(press("Process"))).toBeNull();
    expect(keyName(press("Shift", { shiftKey: true }))).toBeNull();
    expect(keyName(press("F5"))).toBeNull();
    expect(keyName(press("=", { ctrlKey: true }))).toBeNull();
  });
});

describe("parseKeys", () => {
  it("splits notation into keys", () => {
    expect(parseKeys("gg")).toEqual(["g", "g"]);
    expect(parseKeys("g<C-d>")).toEqual(["g", "<C-d>"]);
    expect(parseKeys("<")).toEqual(["<"]);
    expect(parseKeys("<S-Tab>")).toEqual(["<S-Tab>"]);
  });
});

describe("the keymap", () => {
  it.each(ALL_REGION_NAMES)("has no binding in %s that is a prefix of another", (region) => {
    for (const [includeExit, includeOutliner, includeCanvas] of [
      [false, false, false],
      [true, false, false],
      [false, true, false],
      [false, true, true],
      [true, false, true],
    ] as const) {
      const bindings = bindingsFor(region, includeExit, includeOutliner, includeCanvas);
      for (const a of bindings) {
        for (const b of bindings) {
          if (a === b) continue;
          const prefix = a.keys.length <= b.keys.length && a.keys.every((k, i) => b.keys[i] === k);
          expect(prefix, `${a.keys.join("")} (${a.action}) vs ${b.keys.join("")} (${b.action})`).toBe(false);
        }
      }
    }
  });

  it("keeps global bindings active when no region is mounted (e.g. collapsed sidebar)", () => {
    const bindings = bindingsFor(null, false, true, true);
    const actions = new Set(bindings.map((b) => b.action));
    expect(actions.has("goIssues")).toBe(true);
    expect(actions.has("goVerify")).toBe(true);
    expect(actions.has("newThread")).toBe(true);
    expect(actions.has("goOutliner")).toBe(true);
    expect(actions.has("goCanvas")).toBe(true);
    expect(actions.has("open")).toBe(false);
    expect(actions.has("tabNext")).toBe(false);
  });

  it("exposes only non-conflicting cross-surface shell bindings for embedded surfaces", () => {
    const shell = shellBindingsFor(false, true, true);
    const keys = shell.map((b) => b.keys.join(""));
    expect(keys).toEqual(["gi", "gv", "gp", "gn", "?", "go", "gc"]);
    // Canvas-owned shortcuts and region-scoped keys must never be marked as shell bindings.
    for (const forbidden of ["<Tab>", "<S-Tab>", "<C-c>", "[", "]", "i", "v", "h", "t", "p", "e", "l", "a", "x", "s"]) {
      expect(keys).not.toContain(forbidden);
    }
  });

  it("never binds a digit, which would break counts", () => {
    for (const binding of BINDINGS) expect(binding.keys[0]).not.toMatch(/^[0-9]$/);
  });

  it("never binds a key the browser would never deliver", () => {
    for (const binding of BINDINGS) {
      for (const key of binding.keys) {
        expect(key.length === 1 || /^<(?:[CS]-)?[A-Za-z]+>$/.test(key), key).toBe(true);
      }
    }
  });

  it("lets only movement repeat when a key is held", () => {
    const moves = new Set([
      "down",
      "up",
      "threadNext",
      "threadPrevious",
      "regionNext",
      "regionPrevious",
      "halfPageDown",
      "halfPageUp",
      "lineDown",
      "lineUp",
    ]);
    for (const binding of BINDINGS) {
      if (binding.repeat) expect(moves.has(binding.action), binding.action).toBe(true);
    }
  });

  it("describes every binding in the copy catalog", () => {
    for (const binding of BINDINGS)
      expect(initialCatalog[helpFor(binding).copy]?.template, binding.action).toBeTruthy();
  });
});

describe("step", () => {
  const bindings = bindingsFor("transcript");
  const run = (keys: string, pending: Pending = EMPTY) => {
    let state = pending;
    let last: ReturnType<typeof step<(typeof bindings)[number]>> | null = null;
    for (const key of parseKeys(keys)) {
      last = step(bindings, state, key);
      state = last.kind === "pending" ? last.pending : EMPTY;
    }
    return last!;
  };
  const action = (result: ReturnType<typeof step<(typeof bindings)[number]>>) =>
    result.kind === "run" ? [result.binding.action, result.count] : result.kind;

  it("runs single keys and sequences", () => {
    expect(action(run("j"))).toEqual(["down", 1]);
    expect(action(run("gg"))).toEqual(["top", 1]);
    expect(action(run("g"))).toBe("pending");
    expect(action(run("<C-d>"))).toEqual(["halfPageDown", 1]);
  });

  it("applies counts to the bindings that take them", () => {
    expect(action(run("12j"))).toEqual(["down", 12]);
    expect(action(run("3J"))).toEqual(["threadNext", 3]);
    expect(action(run("3yy"))).toEqual(["yank", 1]);
    expect(action(run("100000j"))).toEqual(["down", 999]);
  });

  it("treats a leading 0 as a key, not a count", () => {
    expect(action(run("0"))).toBe("none");
    expect(action(run("10j"))).toEqual(["down", 10]);
  });

  it("skips numeric count prefixes when allowCount is false", () => {
    const shell = shellBindingsFor(false, true, true);
    expect(step(shell, EMPTY, "1", false)).toEqual({ kind: "none" });
    expect(step(shell, EMPTY, "2", false)).toEqual({ kind: "none" });
    expect(step(shell, EMPTY, "3", false)).toEqual({ kind: "none" });
  });

  it("drops a sequence that cannot match, as vim drops gx", () => {
    expect(action(run("gx"))).toBe("none");
    expect(action(run("2gx"))).toBe("none");
    // The key after a dropped sequence starts fresh.
    expect(action(step(bindings, EMPTY, "j"))).toEqual(["down", 1]);
  });

  it("keeps bindings to their regions", () => {
    expect(action(step(bindingsFor("sidebar"), EMPTY, "o"))).toEqual(["preview", 1]);
    expect(action(step(bindingsFor("transcript"), EMPTY, "o"))).toEqual(["toggle", 1]);
    expect(action(step(bindingsFor("requests"), EMPTY, "o"))).toBe("none");
    expect(action(step(bindingsFor("form"), EMPTY, "m"))).toEqual(["pickModel", 1]);
    expect(action(step(bindingsFor("form"), EMPTY, "<CR>"))).toEqual(["choose", 1]);
  });

  it("claims only the Ctrl keys a region binds", () => {
    expect(claims(bindingsFor("transcript"), EMPTY, "<C-d>")).toBe(true);
    expect(claims(bindingsFor("sidebar"), EMPTY, "<C-d>")).toBe(false);
    expect(claims(bindingsFor("sidebar"), EMPTY, "<C-c>")).toBe(true);
    expect(claims(bindingsFor("sidebar"), EMPTY, "<C-f>")).toBe(false);
  });
});

describe("cursor", () => {
  const ids = ["a", "b", "c", "d"];

  it("keeps its entry when the list reorders", () => {
    const cursor = Cursor.at(ids, "c");
    expect(Cursor.resolve(cursor, ["c", "a", "b", "d"])).toBe("c");
  });

  it("lands on the neighbour when its entry goes away", () => {
    const cursor = Cursor.at(ids, "c");
    expect(Cursor.resolve(cursor, ["a", "b", "d"])).toBe("d");
    expect(Cursor.resolve(Cursor.at(ids, "d"), ["a", "b", "c"])).toBe("c");
    expect(Cursor.resolve(cursor, [])).toBeNull();
  });

  it("stops at either end", () => {
    expect(Cursor.move(Cursor.at(ids, "b"), ids, -5).id).toBe("a");
    expect(Cursor.move(Cursor.at(ids, "b"), ids, 5).id).toBe("d");
    expect(Cursor.move(Cursor.START, ids, 1).id).toBe("b");
  });

  it("follows new entries only when asked and only from the last entry", () => {
    const following = Cursor.move(Cursor.at(ids, "c"), ids, 1, true);
    expect(Cursor.resolve(following, [...ids, "e"])).toBe("e");
    const reading = Cursor.move(Cursor.at(ids, "b"), ids, 1, true);
    expect(Cursor.resolve(reading, [...ids, "e"])).toBe("c");
    const plain = Cursor.move(Cursor.at(ids, "c"), ids, 1);
    expect(Cursor.resolve(plain, [...ids, "e"])).toBe("d");
    expect(Cursor.resolve(Cursor.move(following, [...ids, "e"], -1, true), [...ids, "e"])).toBe("d");
  });

  it("starts at the end when it starts following", () => {
    expect(Cursor.resolve(Cursor.END, ids)).toBe("d");
    expect(Cursor.resolve(Cursor.last(ids, true), [...ids, "e"])).toBe("e");
  });
});
