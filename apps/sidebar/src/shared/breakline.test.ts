import { describe, expect, it } from "vitest";
import { appsFor, parseBreak } from "./breakline";

const KNOWN = ["Instagram", "YouTube", "YouTube Music"];

describe(":break's line", () => {
  it("takes how long, then the app, then why", () => {
    expect(parseBreak("20m tiktok", [])).toEqual({ minutes: 20, app: "tiktok" });
    expect(parseBreak("1h15m tiktok to wind down", [])).toEqual({ minutes: 75, app: "tiktok", why: "to wind down" });
  });

  it("takes a name an earlier break used in its spelling, the longest that fits", () => {
    expect(parseBreak("20m instagram", KNOWN)).toEqual({ minutes: 20, app: "Instagram" });
    expect(parseBreak("30m youtube music while cooking", KNOWN)).toEqual({
      minutes: 30,
      app: "YouTube Music",
      why: "while cooking",
    });
    expect(parseBreak("30m youtube talks", KNOWN)).toEqual({ minutes: 30, app: "YouTube", why: "talks" });
  });

  it("takes how far into the row before it", () => {
    expect(parseBreak("20m instagram 1h in", KNOWN)).toEqual({ minutes: 20, app: "Instagram", into: 60 });
    expect(parseBreak("20m instagram 45m in a breather", KNOWN)).toEqual({
      minutes: 20,
      app: "Instagram",
      into: 45,
      why: "a breather",
    });
  });

  it("says what's missing, and never less than Screen Time can time", () => {
    expect(parseBreak("", KNOWN)).toHaveProperty("error");
    expect(parseBreak("instagram", KNOWN)).toHaveProperty("error");
    expect(parseBreak("20m", KNOWN)).toHaveProperty("error");
    expect(parseBreak("10m instagram", KNOWN)).toHaveProperty("error");
  });
});

describe("the app's name, as it's typed", () => {
  it("offers the names that start with what's typed, case aside", () => {
    expect(appsFor("break 20m you", KNOWN).map((a) => a.name)).toEqual(["YouTube", "YouTube Music"]);
    expect(appsFor("break 20m ", KNOWN).map((a) => a.name)).toEqual(KNOWN);
    expect(appsFor("break 20m insta", KNOWN)).toEqual([{ name: "Instagram", line: "break 20m Instagram " }]);
  });

  it("offers nothing before the length, or once it's typed in full", () => {
    expect(appsFor("break 20m", KNOWN)).toEqual([]);
    expect(appsFor("break 20m instagram", KNOWN)).toEqual([]);
    expect(appsFor("commit 20m you", KNOWN)).toEqual([]);
  });
});
