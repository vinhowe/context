import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  claims,
  classifyKeyTarget,
  describePending,
  EMPTY,
  fuzzyFilter,
  fuzzyMatch,
  keyName,
  keyToken,
  listStep,
  parseKeys,
  step,
  type KeyInput,
  type TargetLike,
} from "./keys.ts";

const key = (k: string, mods: Partial<KeyInput> = {}): KeyInput => ({
  key: k,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  shiftKey: false,
  isComposing: false,
  ...mods,
});

const labels = (items: readonly string[], query: string) =>
  fuzzyFilter(items, query, (item) => item).map((match) => match.item);

void describe("fuzzyMatch & fuzzyFilter", () => {
  const models = [
    "Claude Opus 5.5",
    "Claude Sonnet 5.5",
    "Claude Fable 5.2",
    "Claude Haiku 5.5",
    "Claude Opus 4.8",
    "Claude Sonnet 4.6",
  ];

  void it("matches characters in order, case-insensitively, ignoring spaces", () => {
    assert.notEqual(fuzzyMatch("Claude Opus 5.5", "op55"), null);
    assert.equal(fuzzyMatch("Claude Opus 5.5", "55op"), null);
    assert.deepEqual(fuzzyMatch("GPT-6-Astra", "ASTRA")?.positions, [6, 7, 8, 9, 10]);
    assert.notEqual(fuzzyMatch("Claude Sonnet 4.6", "sonnet 46"), null);
    assert.deepEqual(fuzzyMatch("anything", ""), { score: 0, positions: [] });
  });

  void it("ranks word starts, runs, shorter labels, and supports bias + minScore", () => {
    assert.deepEqual(labels(models, ""), models);
    assert.equal(labels(models, "son")[0], "Claude Sonnet 5.5");
    assert.equal(labels(models, "op48")[0], "Claude Opus 4.8");
    assert.equal(labels(models, "h")[0], "Claude Haiku 5.5");
    assert.equal(labels(["Full access with extras", "Full access"], "full")[0], "Full access");
    assert.deepEqual(labels(models, "gpt"), []);
    assert.deepEqual(labels(["b one", "a one"], "one"), ["b one", "a one"]);

    const biased = fuzzyFilter(["Resolved item", "Active item"], "em", (s) => s, {
      bias: (s) => (s.startsWith("Resolved") ? -20 : 0),
      minScore: 0,
    });
    assert.deepEqual(
      biased.map((m) => m.item),
      ["Active item"],
    );
  });
});

void describe("key-notation", () => {
  void it("formats vim keyName, chord keyToken, parseKeys, and listStep", () => {
    assert.equal(keyName(key("j")), "j");
    assert.equal(keyName(key("[", { ctrlKey: true })), "<Esc>");
    assert.equal(keyName(key("k", { metaKey: true })), null);
    assert.equal(keyToken(key("k", { metaKey: true, code: "KeyK" })), "<D-k>");
    assert.equal(keyToken(key("∆", { altKey: true, code: "KeyJ" })), "<A-j>");
    assert.equal(keyToken(key("z", { metaKey: true, shiftKey: true, code: "KeyZ" })), "<D-Z>");
    assert.equal(keyToken(key("Enter", { shiftKey: true })), "<S-CR>");
    assert.equal(keyToken(key("a", { isComposing: true })), null);
    assert.deepEqual(parseKeys("g<C-d>"), ["g", "<C-d>"]);

    assert.equal(listStep(key("ArrowDown")), 1);
    assert.equal(listStep(key("ArrowUp")), -1);
    assert.equal(listStep(key("n", { ctrlKey: true })), 1);
    assert.equal(listStep(key("p", { ctrlKey: true })), -1);
    assert.equal(listStep(key("ArrowDown", { metaKey: true })), 0);
    assert.equal(listStep(key("n", { ctrlKey: true, isComposing: true })), 0);
  });
});

void describe("key-scope & key-sequence", () => {
  void it("classifies app, shell, and exclusive/foreign scopes", () => {
    const mockTarget = (attrs: Record<string, string | null>): TargetLike => ({
      closest(selector: string) {
        if (selector.includes("input") && attrs.foreign) return { getAttribute: () => null };
        if (selector === "[data-key-scope]" && attrs.scope !== undefined) {
          return { getAttribute: () => attrs.scope ?? null };
        }
        return null;
      },
    });
    assert.equal(classifyKeyTarget(null), "app");
    assert.equal(classifyKeyTarget(mockTarget({ foreign: "1", scope: "shell" })), "foreign");
    assert.equal(classifyKeyTarget(mockTarget({ scope: "shell" })), "shell");
    assert.equal(classifyKeyTarget(mockTarget({ scope: "exclusive" })), "foreign");
    assert.equal(classifyKeyTarget(mockTarget({ scope: "overlay" })), "app");
  });

  void it("steps prefix-free and ambiguous-prefix binding tables", () => {
    const bindings = [
      { id: "go", keys: ["g"], count: false },
      { id: "top", keys: ["g", "g"], count: false },
      { id: "down", keys: ["j"], count: true },
    ] as const;

    const firstG = step(bindings, EMPTY, "g", false);
    assert.equal(firstG.kind, "pending");
    assert.equal(firstG.exact?.id, "go");
    assert.equal(describePending(firstG.pending), "g");
    assert.equal(claims(bindings, firstG.pending, "g"), true);

    const secondG = step(bindings, firstG.pending, "g", false);
    assert.equal(secondG.kind, "run");
    assert.equal(secondG.binding.id, "top");

    const count3 = step(bindings, EMPTY, "3");
    assert.equal(count3.kind, "pending");
    const down3 = step(bindings, count3.pending, "j");
    assert.equal(down3.kind, "run");
    assert.equal(down3.count, 3);
  });
});
