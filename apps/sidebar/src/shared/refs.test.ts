import { describe, expect, it } from "vitest";
import { Backlinks, refsIn, refTo } from "./refs";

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

describe("backlinks", () => {
  it("follow what each text refers to now", () => {
    const b = new Backlinks();
    b.set("A", "see [[T]] and [[U]], [[T]] again");
    b.set("B", "also [[T]]");
    b.set("T", "itself [[T]]");
    expect(b.of("T")).toEqual(["A", "B"]);
    b.set("A", "only [[U]] now");
    expect(b.of("T")).toEqual(["B"]);
    expect(b.of("U")).toEqual(["A"]);
  });
});
