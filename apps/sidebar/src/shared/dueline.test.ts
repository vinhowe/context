import { describe, expect, it } from "vitest";
import { parseDue } from "./dueline";

const TODAY = "2026-10-14"; // a Wednesday

describe(":due's words", () => {
  it("a day, and how long before you'd start", () => {
    expect(parseDue("fri", TODAY)).toEqual({ day: "2026-10-16" });
    expect(parseDue("oct 20 5d", TODAY)).toEqual({ day: "2026-10-20", lead: 5 });
    expect(parseDue("3d 1w", TODAY)).toEqual({ day: "2026-10-17", lead: 7 });
  });
  it("none: not due any more", () => {
    expect(parseDue("none", TODAY)).toEqual({ day: null });
  });
  it("what doesn't read says what would", () => {
    expect(parseDue("someday", TODAY)).toHaveProperty("error");
    expect(parseDue("fri soon", TODAY)).toHaveProperty("error");
  });
});
