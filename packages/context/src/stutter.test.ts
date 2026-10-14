import { describe, expect, it } from "vitest";
import { Stutters } from "./stutter";

describe("stutters", () => {
  it("none in the first minute's grace", () => {
    const s = new Stutters(() => 0.5);
    expect([0, 10_000, 60_000].map((t) => s.due(t, 0))).toEqual([0, 0, 0]);
  });

  it("at the worst, a long freeze every couple of seconds of scrolling", () => {
    const s = new Stutters(() => 0.5);
    const frozen = [];
    for (let t = 0; t <= 20_000; t += 100) {
      const ms = s.due(t, 1);
      if (ms) frozen.push(ms);
    }
    expect(frozen.length).toBeGreaterThanOrEqual(6);
    expect(frozen.every((ms) => ms >= 250 && ms <= 900)).toBe(true);
  });

  it("mild ones are short and rare", () => {
    const s = new Stutters(() => 0.5);
    const frozen = [];
    for (let t = 0; t <= 60_000; t += 100) {
      const ms = s.due(t, 0.05);
      if (ms) frozen.push(ms);
    }
    expect(frozen.length).toBeLessThanOrEqual(6);
    expect(frozen.every((ms) => ms < 300)).toBe(true);
  });

  it("input that came during a freeze is lost", () => {
    const s = new Stutters(() => 0.5);
    let at = 0;
    while (!s.due(at, 1)) at += 100;
    expect([s.swallowed(at + 10), s.swallowed(at + 5000), s.swallowed(at - 10)]).toEqual([true, false, false]);
  });
});
