import { describe, expect, it } from "vitest";
import { parseToday } from "./todayline";

describe(":today's line", () => {
  it("takes the words as what to add, then how long, a time or a part of the day", () => {
    expect(parseToday("Breakfast 30m")).toEqual({ name: "Breakfast", limit: 30 });
    expect(parseToday("make partner breakfast 20m 8am")).toEqual({
      name: "make partner breakfast",
      limit: 20,
      at: "08:00",
    });
    expect(parseToday("call the bank")).toEqual({ name: "call the bank" });
    expect(parseToday("garden afternoon")).toEqual({ name: "garden", part: "afternoon" });
  });

  it("with <row> after a length or a time: planned alongside it", () => {
    expect(parseToday("Read 30m with blog")).toEqual({ name: "Read", limit: 30, with: "blog" });
    expect(parseToday("Read 30m with blog post")).toEqual({ name: "Read", limit: 30, with: "blog post" });
  });

  it("with in a name stays the name's", () => {
    expect(parseToday("Lunch with Ana 45m")).toEqual({ name: "Lunch with Ana", limit: 45 });
    expect(parseToday("Read with blog")).toEqual({ name: "Read with blog" });
  });

  it("says what's missing or doesn't read", () => {
    expect(parseToday("")).toHaveProperty("error");
    expect(parseToday("30m")).toHaveProperty("error");
    expect(parseToday("nap 25:00")).toHaveProperty("error");
  });
});
