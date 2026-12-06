import { describe, expect, it } from "vitest";
import { firstLink, ownWords, pieces } from "./words";

describe("an entry's words, cut at its links", () => {
  it("keeps the words around a markdown link, and the link's own words", () => {
    expect(pieces("[Risks](https://arxiv.org/abs/1906.01820), Hubinger. The load-bearer")).toEqual([
      { words: "Risks", url: "https://arxiv.org/abs/1906.01820" },
      ", Hubinger. The load-bearer",
    ]);
  });

  it("names a bare address by its host, and finds a second link", () => {
    expect(pieces("see https://www.cold-takes.com/x and [y](https://a.org/y)")).toEqual([
      "see ",
      { words: "cold-takes.com", url: "https://www.cold-takes.com/x" },
      " and ",
      { words: "y", url: "https://a.org/y" },
    ]);
  });

  it("keeps an address's own parentheses", () => {
    expect(pieces("[Contact (novel)](https://en.wikipedia.org/wiki/Contact_(novel)), Sagan")).toEqual([
      { words: "Contact (novel)", url: "https://en.wikipedia.org/wiki/Contact_(novel)" },
      ", Sagan",
    ]);
    expect(pieces("(see https://a.org/x)")).toEqual(["(see ", { words: "a.org", url: "https://a.org/x" }, ")"]);
  });

  it("unescapes a link's words", () => {
    expect(pieces("[a \\] b](https://a.org)")).toEqual([{ words: "a ] b", url: "https://a.org" }]);
  });
});

describe("what a card makes of them", () => {
  it("links to the first address", () => {
    expect(firstLink("[a](https://a.org) then https://b.org")).toBe("https://a.org");
    expect(firstLink("no links")).toBeNull();
  });

  it("has words of its own besides its links, or (a stashed page) only its link", () => {
    expect(ownWords("[Page](https://a.org)")).toBe(false);
    expect(ownWords("https://a.org, ")).toBe(false);
    expect(ownWords("[Page](https://a.org), Bostrom")).toBe(true);
  });
});
