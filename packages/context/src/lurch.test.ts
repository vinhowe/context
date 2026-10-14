import { describe, expect, it } from "vitest";
import { Lurches } from "./lurch";

const over = (l: Lurches, g: number, secs: number) => {
  const got = [];
  for (let t = 0; t <= secs * 1000; t += 100) {
    const x = l.due(t, g);
    if (x) got.push(x);
  }
  return got;
};

describe("lurches while you scroll", () => {
  it("none in the first minute's grace", () => {
    expect(over(new Lurches(() => 0.5), 0, 60)).toEqual([]);
  });

  it("at the worst, a long one every couple of seconds of scrolling", () => {
    const got = over(new Lurches(() => 0.5), 1, 20);
    expect(got.length).toBeGreaterThanOrEqual(6);
    expect(got.every((l) => l.px >= 120 && l.px <= 260 && l.ms >= 320 && l.ms <= 700)).toBe(true);
  });

  it("mild ones are small, short and rare", () => {
    const got = over(new Lurches(() => 0.5), 0.05, 60);
    expect(got.length).toBeLessThanOrEqual(6);
    expect(got.every((l) => l.px < 90 && l.ms < 300)).toBe(true);
  });
});
