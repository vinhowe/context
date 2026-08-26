import { describe, it, expect } from "vitest";
import { SettleTracker, settleExcluded } from "./settle.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("SettleTracker", () => {
  it("fires once with accumulated paths after vault-wide quiet", async () => {
    const fired: string[][] = [];
    const t = new SettleTracker((p) => fired.push(p), 50);
    t.touch("a.md");
    t.touch("b.md");
    await sleep(120);
    expect(fired).toEqual([["a.md", "b.md"]]);
  });

  it("any edit anywhere pushes the horizon out (global, not per-file)", async () => {
    const fired: string[][] = [];
    const t = new SettleTracker((p) => fired.push(p), 80);
    t.touch("a.md");
    await sleep(50);
    t.touch("b.md"); // resets the clock for BOTH
    await sleep(50);
    expect(fired).toEqual([]); // a.md alone would have settled by now — but the vault wasn't quiet
    await sleep(60);
    expect(fired).toEqual([["a.md", "b.md"]]);
  });

  it("re-touching after a fire starts a fresh batch", async () => {
    const fired: string[][] = [];
    const t = new SettleTracker((p) => fired.push(p), 40);
    t.touch("a.md");
    await sleep(70);
    t.touch("c.md");
    await sleep(70);
    expect(fired).toEqual([["a.md"], ["c.md"]]);
  });
});

describe("settleExcluded", () => {
  it("excludes machine-owned regions and config, includes daily notes", () => {
    expect(settleExcluded("gates/playbook.md")).toBe(true);
    expect(settleExcluded("evidence/insomnia.md")).toBe(true);
    expect(settleExcluded("time-blocks/2026-08-24.md")).toBe(true);
    expect(settleExcluded("specs/eod-review.md")).toBe(true);
    expect(settleExcluded("_router.md")).toBe(true);
    expect(settleExcluded("2026-08-24.md")).toBe(false);
    expect(settleExcluded("shopping list.md")).toBe(false);
  });
});

import { intentKey } from "./proposals.js";
describe("proposal dedupe key", () => {
  it("ignores rephrasing when item and target match", () => {
    expect(intentKey('add "Butter" to shopping list.md under ## Inbox')).toBe(
      intentKey('Add "butter" to shopping list.md under ## Inbox as an unchecked item'),
    );
  });
  it("distinguishes different items and different targets", () => {
    expect(intentKey('add "Butter" to shopping list.md')).not.toBe(intentKey('add "Swiffer" to shopping list.md'));
    expect(intentKey('add "Butter" to shopping list.md')).not.toBe(intentKey('add "Butter" to reading.md'));
  });
  it("falls back to full text without quotes/target", () => {
    expect(intentKey("do the thing")).toBe("do the thing");
  });
});
