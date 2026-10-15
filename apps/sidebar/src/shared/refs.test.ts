import { describe, expect, it } from "vitest";
import { refsIn, refTo } from "./refs";

describe("references to entries", () => {
  it("are the id alone, written and read back where they are", () => {
    const text = `see ${refTo("01JABC")} and ${refTo("groc")}`;
    expect(text).toBe("see [[01JABC]] and [[groc]]");
    expect(refsIn(text)).toEqual([
      { from: 4, to: 14, entry: "01JABC" },
      { from: 19, to: 27, entry: "groc" },
    ]);
  });
  it("aren't words in brackets", () => {
    expect(refsIn("[[a note]] [x](y) [[]]")).toEqual([]);
  });
});
