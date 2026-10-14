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

  it("at the worst, a long one about every second of scrolling", () => {
    const got = over(new Lurches(() => 0.5), 1, 20);
    expect(got.length).toBeGreaterThanOrEqual(18);
    expect(got.every((l) => l.px >= 120 && l.px <= 260 && l.ms >= 250 && l.ms <= 550)).toBe(true);
  });

  it("mild ones are small and short, every few seconds", () => {
    const got = over(new Lurches(() => 0.5), 0.05, 60);
    expect(got.length).toBeGreaterThanOrEqual(12);
    expect(got.length).toBeLessThanOrEqual(18);
    expect(got.every((l) => l.px < 90 && l.ms < 300)).toBe(true);
  });
});
