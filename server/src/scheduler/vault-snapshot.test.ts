import { describe, it, expect } from "vitest";
import { changedFiles, combinedDiff } from "./vault-snapshot.js";

describe("changedFiles", () => {
  it("detects edits, creations, and deletions", () => {
    const before = new Map([
      ["a.md", "hello\n"],
      ["b.md", "keep\n"],
      ["gone.md", "old\n"],
    ]);
    const after = new Map([
      ["a.md", "hello world\n"], // edited
      ["b.md", "keep\n"], // unchanged
      ["new.md", "fresh\n"], // created
    ]);
    const ch = changedFiles(before, after);
    expect(ch.map((c) => c.path)).toEqual(["a.md", "gone.md", "new.md"]); // sorted, b.md excluded
    expect(ch.find((c) => c.path === "new.md")).toMatchObject({ before: "", after: "fresh\n" });
    expect(ch.find((c) => c.path === "gone.md")).toMatchObject({ before: "old\n", after: "" });
  });
  it("is empty when nothing changed", () => {
    const m = new Map([["a.md", "x\n"]]);
    expect(changedFiles(m, new Map(m))).toEqual([]);
  });
});

describe("combinedDiff", () => {
  it("renders a patch mentioning each changed file", () => {
    const d = combinedDiff([{ path: "notes/x.md", before: "a\n", after: "b\n" }]);
    expect(d).toContain("notes/x.md");
    expect(d).toContain("-a");
    expect(d).toContain("+b");
  });
});
