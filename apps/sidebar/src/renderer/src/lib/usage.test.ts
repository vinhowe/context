import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Count } from "$shared/usage";
import { configureUsage, flushUsage, used } from "./usage";

const FIXED_NOW = Date.parse("2026-10-05T14:03:20Z");
let sent: Count[][] = [];

beforeEach(() => {
  vi.useFakeTimers({ now: FIXED_NOW });
  sent = [];
  configureUsage({ where: () => ({ in: "today", row: "plan" }), send: (c) => sent.push(c) });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "__usageDriven");
  vi.useRealTimers();
});

describe("counting in the window", () => {
  it("counts where it happened, and sends only when flushed", () => {
    used("row.remove", "dd");
    used("row.remove", "dd");
    expect(sent).toEqual([]);
    flushUsage();
    expect(sent).toEqual([[{ m: "2026-10-05T14:03", f: "row.remove", via: "dd", in: "today", row: "plan", n: 2 }]]);
    flushUsage();
    expect(sent).toHaveLength(1);
  });

  it("says when an agent was driving, for two minutes after its last key", () => {
    Reflect.set(globalThis, "__usageDriven", FIXED_NOW);
    used("move.line", "j");
    vi.advanceTimersByTime(2 * 60_000);
    used("move.line", "j");
    flushUsage();
    expect(sent[0]?.map((c) => c.by)).toEqual(["cdp", undefined]);
  });

  it("never gets in the way: a failing send or a failing where is dropped", () => {
    configureUsage({
      where: () => {
        throw new Error("no view");
      },
      send: () => {
        throw new Error("no main");
      },
    });
    expect(() => {
      used("undo", "u");
      flushUsage();
    }).not.toThrow();
  });
});
