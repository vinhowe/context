import { describe, expect, it } from "vitest";
import { linkedIn, linksIn, linkTo } from "./entrylinks";

describe("links to entries, in notes", () => {
  it("are written by id, readable as a named link, and read back", () => {
    const link = linkTo("01ABC", "a [bracketed]  title");
    expect(link).toBe("[a \\[bracketed\\] title](entry:01ABC)");
    expect(linksIn(`See ${link} and more.`)).toEqual([
      { from: 4, to: 4 + link.length, words: "a [bracketed] title", entry: "01ABC" },
    ]);
  });
  it("list each entry once, in the order first linked; other links aren't entries", () => {
    const text = `${linkTo("b", "B")} ${linkTo("a", "A")} [web](https://example.com) ${linkTo("b", "again")}`;
    expect(linkedIn(text)).toEqual(["b", "a"]);
  });
});
