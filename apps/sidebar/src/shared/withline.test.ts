import { describe, expect, it } from "vitest";
import { rowsFor } from "./withline";

const ROWS = ["Blog outline", "Read the paper", "Lunch with Ana"];

describe(":with's line", () => {
  it("offers the day's rows that fit what's typed, the closest first", () => {
    expect(rowsFor("with bl", ROWS).map((r) => r.name)).toEqual(["Blog outline"]);
    expect(rowsFor("with ", ROWS).map((r) => r.name)).toEqual(ROWS);
    expect(rowsFor("with read", ROWS)).toEqual([{ name: "Read the paper", line: "with Read the paper" }]);
    expect(rowsFor("today Notes 30m with bl", ROWS)).toEqual([
      { name: "Blog outline", line: "today Notes 30m with Blog outline" },
    ]);
  });

  it("offers nothing before a space, for other commands, or once a row's name is typed in full", () => {
    expect(rowsFor("with", ROWS)).toEqual([]);
    expect(rowsFor("commit bl", ROWS)).toEqual([]);
    expect(rowsFor("with blog outline", ROWS)).toEqual([]);
  });
});
