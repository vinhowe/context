import { describe, expect, it } from "vitest";
import { type Model, type Draft } from "$shared/model";
import { namesFor, unnamed } from "./naming";
import { localModel } from "$shared/livestore/local";

const run = (...drafts: Draft[]): Model => {
  const m = localModel();
  drafts.forEach((d, i) =>
    m.apply({
      id: String(i).padStart(4, "0"),

      at: `2026-11-23T00:00:${String(i).padStart(2, "0")}Z`,
      actor: "you",
      device: "d",
      ...d,
    }),
  );
  return m;
};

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
