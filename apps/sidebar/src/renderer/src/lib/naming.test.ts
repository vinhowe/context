import { describe, expect, it } from "vitest";
import { createClock } from "$tests/test-helpers";
import { namesFor, unnamed } from "./naming";

const { makeModel: run } = createClock("2026-11-23T00:00:00Z", 1000, "d");

describe(":names", () => {
  const m = run(
    { type: "create", data: { entry: "G", text: "Gym" } },
    { type: "open", data: { entry: "G" } },
    { type: "create", data: { entry: "L", text: "whether the drift is just the cost of switching" } },
    { type: "open", data: { entry: "L" } },
    { type: "create", data: { entry: "N", text: "Named" } },
    { type: "open", data: { entry: "N" } },
    { type: "title", data: { entry: "N", title: "Named" } },
    { type: "create", data: { entry: "P", text: "a loose line" } },
  );
  it("lists threads with no name said, newest first, the short ones as names", () => {
    expect(unnamed(m)).toEqual([
      { id: "L", line: "whether the drift is just the cost of switching", short: false },
      { id: "G", line: "Gym", short: true },
    ]);
  });
  it("names the checked ones by their line", () => {
    expect(namesFor(unnamed(m), new Set(["G"]))).toEqual([{ type: "title", data: { entry: "G", title: "Gym" } }]);
  });
});
