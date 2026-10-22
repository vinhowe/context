import { describe, expect, it } from "vitest";
import { quirksOf } from "./quirks";

describe("a card's own foil", () => {
  it("is the same each time for a reading", () => {
    expect(quirksOf("01M4YAQX6J6SP5J5A7GZY934HH")).toEqual(quirksOf("01M4YAQX6J6SP5J5A7GZY934HH"));
  });

  it("differs from reading to reading, and every pattern and metal comes up", () => {
    const all = Array.from({ length: 200 }, (_, i) => quirksOf(`01M4YAQX6J6SP5J5A7GZY93${String(i).padStart(3, "0")}`));
    expect(new Set(all.map((q) => JSON.stringify(q))).size).toBe(200);
    expect(new Set(all.map((q) => q.pattern))).toEqual(new Set([0, 1, 2, 3, 4]));
    expect(new Set(all.map((q) => q.tint.join()))).toHaveProperty("size", 4);
  });
});
