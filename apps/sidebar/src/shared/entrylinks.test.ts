import { describe, expect, it } from "vitest";
import { lineEntry, linkedIn, linksIn, linkTo } from "./entrylinks";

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
  it("tell a line asked to be an entry what it is, or how to make it one", () => {
    expect(lineEntry("- [ ] call the dentist ")).toEqual({ prefix: "- ", words: "call the dentist", ticked: false });
    expect(lineEntry("  2. [x] book it")).toEqual({ prefix: "  2. ", words: "book it", ticked: true });
    expect(lineEntry("## Next")).toEqual({ prefix: "## ", words: "Next", ticked: false });
    expect(lineEntry("plain words")).toEqual({ prefix: "", words: "plain words", ticked: false });
    expect(lineEntry(`- ${linkTo("01A", "sketch")}`)).toEqual({ linked: "01A" });
    expect(lineEntry(`see ${linkTo("01A", "sketch")} first`)).toBeNull();
    expect(lineEntry("- ")).toBeNull();
    expect(lineEntry("")).toBeNull();
  });
});
