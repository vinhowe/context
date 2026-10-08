import { describe, expect, it } from "vitest";
import { inFront, topWindows, windowWords } from "./attention";

const seen = [
  { at: 0, app: "Xcode", title: "Context" },
  { at: 60_000, app: "Arc", title: "GitHub" },
  { at: 90_000, app: "", title: "" },
  { at: 300_000, app: "Xcode", title: "Context" },
];

describe("what was in front", () => {
  it("each sample until the next, clipped to the stretches, longest first (ties as seen), away aside", () => {
    expect(topWindows(seen, [{ from: 30_000, to: 120_000 }], 400_000)).toEqual([
      { app: "Xcode", title: "Context", ms: 30_000 },
      { app: "Arc", title: "GitHub", ms: 30_000 },
    ]);
    expect(
      topWindows(
        seen,
        [
          { from: 0, to: 60_000 },
          { from: 300_000, to: 400_000 },
        ],
        400_000,
      ),
    ).toEqual([{ app: "Xcode", title: "Context", ms: 160_000 }]);
  });

  it("how long, all told: what counted (away and the pedal box aside)", () => {
    expect(inFront(seen, [{ from: 0, to: 400_000 }], 400_000).ms).toBe(190_000);
  });

  it("a window in a few words", () => {
    expect(windowWords({ app: "Xcode", title: "Context" })).toBe("Xcode, Context");
    expect(windowWords({ app: "Finder", title: "" })).toBe("Finder");
  });
});
