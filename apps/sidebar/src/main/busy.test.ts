import { describe, expect, it } from "vitest";
import { ranBetween, timed } from "./busy";

const hold = (ms: number): void => {
  const until = performance.now() + ms;
  while (performance.now() < until) {
    /* busy */
  }
};

describe("what main was doing", () => {
  it("names work that held it, only where it overlaps, and passes results and errors through", () => {
    const before = performance.now();
    expect(timed("quick", () => 1)).toBe(1);
    timed("slow", () => {
      hold(30);
    });
    expect(() =>
      timed("throws", () => {
        hold(25);
        throw new Error("no");
      }),
    ).toThrow("no");
    const after = performance.now();
    expect(ranBetween(before, after)).toMatch(/^slow \d+ms, throws \d+ms$/);
    expect(ranBetween(after, after + 1000)).toBe("");
  });
});
