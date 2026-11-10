import { describe, expect, it } from "vitest";
import { drawn } from "./panecolumns";

describe("panes drawn as the window grows", () => {
  it("docked right: the one you're in stays at the edge while the ones before it come in", () => {
    expect([1, 2, 3, 4, 5].map((fit) => drawn(5, 2, fit, "right"))).toEqual([
      [2, 2],
      [1, 2],
      [0, 2],
      [0, 3],
      [0, 4],
    ]);
  });

  it("docked left: the ones after it first", () => {
    expect([1, 3, 5].map((fit) => drawn(5, 2, fit, "left"))).toEqual([
      [2, 2],
      [2, 4],
      [0, 4],
    ]);
  });
});
