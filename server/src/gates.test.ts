import { describe, it, expect } from "vitest";
import { isoWeek, currentForm, type GateDef } from "./gates.js";
import { randomPick } from "./random-pick.js";

describe("isoWeek", () => {
  it("matches known ISO week numbers", () => {
    expect(isoWeek("2026-01-01")).toBe(1); // Thu
    expect(isoWeek("2026-07-18")).toBe(29); // Sat of W29
    expect(isoWeek("2026-12-28")).toBe(53); // Mon of W53
    expect(isoWeek("2025-12-29")).toBe(1); // Mon belonging to 2026-W01
  });
});

describe("currentForm", () => {
  const gate: GateDef = {
    id: "g",
    label: "G",
    warrants: [],
    substitute: "",
    forms: ["a", "b", "c"],
    force_form: null,
  };
  it("pins to force_form when set", () => {
    expect(currentForm({ ...gate, force_form: "b" })).toBe("b");
  });
  it("rotates by ISO week otherwise", () => {
    expect(gate.forms).toContain(currentForm(gate));
  });
  it("falls back to baseline with an empty roster", () => {
    expect(currentForm({ ...gate, forms: [] })).toBe("baseline");
  });
});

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
