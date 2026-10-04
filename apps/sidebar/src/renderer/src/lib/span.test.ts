import { describe, expect, it } from "vitest";
import { offsetOf, spanOf } from "./span";

const tens = (n: number): number[] => Array.from({ length: n }, () => 10);

describe("spanOf", () => {
  it("renders what overlaps the view and the margin around it", () => {
    expect(spanOf(tens(100), 500, 100, 50)).toEqual({ from: 45, to: 65, above: 450, below: 350 });
  });

  it("starts at the top", () => {
    expect(spanOf(tens(100), 0, 100, 50)).toEqual({ from: 0, to: 15, above: 0, below: 850 });
  });

  it("keeps the view within the list: past the end is the end", () => {
    expect(spanOf(tens(100), 5000, 100, 50)).toEqual({ from: 85, to: 100, above: 850, below: 0 });
  });

  it("renders everything when it all fits", () => {
    expect(spanOf(tens(5), 0, 100, 50)).toEqual({ from: 0, to: 5, above: 0, below: 0 });
  });

  it("counts a tall row that reaches into view", () => {
    const heights = [10, 400, 10, 10, 10];
    expect(spanOf(heights, 300, 20, 0)).toMatchObject({ from: 1, to: 2, above: 10 });
  });

  it("an empty list renders nothing", () => {
    expect(spanOf([], 0, 100, 50)).toEqual({ from: 0, to: 0, above: 0, below: 0 });
  });
});

describe("offsetOf", () => {
  it("adds up the rows above", () => {
    expect(offsetOf([5, 10, 20], 2)).toBe(15);
    expect(offsetOf([5, 10, 20], 0)).toBe(0);
  });
});
