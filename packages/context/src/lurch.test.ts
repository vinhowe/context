import { describe, expect, it } from "vitest";
import { Lurches } from "./lurch";

describe("lurches while you scroll", () => {
  it("all the time: a long one about every second of scrolling, from the first", () => {
    const l = new Lurches(() => 0.5);
    const got = [];
    for (let t = 0; t <= 20_000; t += 100) {
      const x = l.due(t);
      if (x) got.push(x);
    }
    expect(got.length).toBeGreaterThanOrEqual(20);
    expect(got.every((x) => x.px >= 120 && x.px <= 260 && x.ms >= 250 && x.ms <= 550)).toBe(true);
  });

  it("half the time against your scrolling", () => {
    // The first is placed (one roll); each then takes four: the next, how far, how long, which way.
    const rolls = [0.5, 0.5, 0.5, 0.5, 0.2, 0.5, 0.5, 0.5, 0.8];
    let i = 0;
    const l = new Lurches(() => rolls[i++ % rolls.length] ?? 0.5);
    const got = [];
    for (let t = 0; t <= 5000 && got.length < 2; t += 100) {
      const x = l.due(t);
      if (x) got.push(x.against);
    }
    expect(got).toEqual([true, false]);
  });
});
