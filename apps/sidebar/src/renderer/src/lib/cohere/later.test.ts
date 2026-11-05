import { describe, expect, it } from "vitest";
import { laterTimes } from "./later";

const labels = (now: Date) => laterTimes(now).map((t) => [t.key, t.label, t.at.getDate(), t.at.getHours()]);

describe("laterTimes", () => {
  it("offers tonight while it's ahead", () => {
    expect(labels(new Date(2026, 9, 30, 14, 0))).toEqual([
      ["1", "in 1h", 30, 15],
      ["2", "in 3h", 30, 17],
      ["3", "tonight", 30, 20],
      ["4", "tomorrow", 31, 9],
    ]);
  });

  it("leaves tonight out once it's come", () => {
    expect(laterTimes(new Date(2026, 9, 30, 20, 30)).map((t) => t.label)).toEqual(["in 1h", "in 3h", "tomorrow"]);
  });

  it("goes by the plan's day: at 1am, tomorrow morning is this one", () => {
    expect(labels(new Date(2026, 9, 31, 1, 0)).at(-1)).toEqual(["3", "tomorrow", 31, 9]);
  });
});
