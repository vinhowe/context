import { describe, expect, it } from "vitest";
import { Drift } from "./shield";

describe("the pointer moving", () => {
  it("is a move past a few pixels, and not trackpad jitter", () => {
    const d = new Drift();
    expect(d.moved(100, 100)).toBe(true);
    expect(d.moved(102, 101)).toBe(false);
    expect(d.moved(103, 102)).toBe(false);
    expect(d.moved(130, 100)).toBe(true);
  });
});
