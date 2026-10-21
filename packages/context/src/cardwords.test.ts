import { describe, expect, it } from "vitest";
import { nameAndRest } from "./cardwords";

const risks = { words: "Risks from Learned Optimization", url: "https://arxiv.org/abs/1906.01820" };

describe("a card's words, as its name and its text", () => {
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
