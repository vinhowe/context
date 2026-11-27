import { describe, it, expect } from "vitest";
import { randomPick } from "./random-pick.js";

describe("randomPick", () => {
  it("rejects fewer than 2 candidates", () => {
    expect(() => randomPick(["only"])).toThrow();
    expect(() => randomPick("nope")).toThrow();
  });
  it("draws from the list, uniformly enough to hit both sides", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) seen.add(randomPick(["x", "y"]).pick);
    expect(seen).toEqual(new Set(["x", "y"]));
  });
  it("trims and drops empty candidates", () => {
    const d = randomPick(["  a  ", "", "b"]);
    expect(d.candidates).toEqual(["a", "b"]);
  });
});
