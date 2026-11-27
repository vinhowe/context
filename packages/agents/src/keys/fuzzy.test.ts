import { describe, expect, it } from "vitest";

import { fuzzyFilter, fuzzyMatch } from "./fuzzy";

const labels = (items: readonly string[], query: string) =>
  fuzzyFilter(items, query, (item) => item).map((match) => match.item);

describe("fuzzyMatch", () => {
  it("matches characters in order, case-insensitively", () => {
    expect(fuzzyMatch("Claude Opus 5.5", "op55")).not.toBeNull();
    expect(fuzzyMatch("Claude Opus 5.5", "55op")).toBeNull();
    expect(fuzzyMatch("GPT-6-Astra", "ASTRA")?.positions).toEqual([6, 7, 8, 9, 10]);
  });

  it("ignores spaces in the query", () => {
    expect(fuzzyMatch("Claude Sonnet 4.6", "sonnet 46")).not.toBeNull();
  });

  it("matches everything with an empty query", () => {
    expect(fuzzyMatch("anything", "")).toEqual({ score: 0, positions: [] });
  });
});

describe("fuzzyFilter", () => {
  const models = [
    "Claude Opus 5.5",
    "Claude Sonnet 5.5",
    "Claude Fable 5.2",
    "Claude Haiku 5.5",
    "Claude Opus 4.8",
    "Claude Sonnet 4.6",
  ];

  it("keeps the original order with no query", () => {
    expect(labels(models, "")).toEqual(models);
  });

  it("ranks word starts and runs first", () => {
    expect(labels(models, "son")[0]).toBe("Claude Sonnet 5.5");
    expect(labels(models, "op48")[0]).toBe("Claude Opus 4.8");
    expect(labels(models, "h")[0]).toBe("Claude Haiku 5.5");
  });

  it("prefers the shorter label when the fit is the same", () => {
    expect(labels(["Full access with extras", "Full access"], "full")[0]).toBe("Full access");
  });

  it("drops what does not match", () => {
    expect(labels(models, "gpt")).toEqual([]);
    expect(labels(["Ask before everything", "Ask before commands", "Full access"], "every")).toEqual([
      "Ask before everything",
    ]);
  });

  it("keeps ties in their original order", () => {
    expect(labels(["b one", "a one"], "one")).toEqual(["b one", "a one"]);
  });
});
