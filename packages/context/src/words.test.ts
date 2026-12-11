import { describe, expect, it } from "vitest";
import { firstLink, nameAndRest, ownWords, pieces } from "./words";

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

describe("a card's words, as its name and its text", () => {
  const risks = { words: "Risks from Learned Optimization", url: "https://arxiv.org/abs/1906.01820" };

  it("names it by its first link, and keeps the rest without the comma the cut left", () => {
    expect(nameAndRest([risks, ", Hubinger et al. The vocabulary load-bearer."])).toEqual({
      name: [risks],
      rest: ["Hubinger et al. The vocabulary load-bearer."],
    });
  });

  it("keeps words before the link, and a second link where it sits", () => {
    const more = { words: "the series", url: "https://a.org" };
    expect(nameAndRest(["Read ", risks, " then ", more])).toEqual({ name: [risks], rest: ["Read ", " then ", more] });
  });

  it("is only its link when stashed: nothing else", () => {
    expect(nameAndRest([risks])).toEqual({ name: [risks], rest: [] });
  });

  it("with no link, is named by its first line", () => {
    expect(nameAndRest(["Superintelligence\nBostrom, the book"])).toEqual({
      name: ["Superintelligence"],
      rest: ["Bostrom, the book"],
    });
    expect(nameAndRest(["Just a thought"])).toEqual({ name: ["Just a thought"], rest: [] });
  });
});
