import { describe, expect, it } from "vitest";
import { fuzzyHas, hasWords, readWords, startsWords } from "./fuzzy";

describe("words, matched the way fzf does", () => {
  it("matches a word as written, or its letters in order close together", () => {
    expect(fuzzyHas("framing", "framing: tools first")).toBe(true);
    expect(fuzzyHas("framng", "framing: tools first")).toBe(true);
    expect(fuzzyHas("grocries", "groceries for the week")).toBe(true);
    expect(fuzzyHas("jbap", "job apps")).toBe(true);
  });

  it("doesn't match letters strewn across a long text", () => {
    expect(fuzzyHas("blog", "be loud on google")).toBe(false);
    expect(fuzzyHas("mtg", "meeting")).toBe(false);
    expect(fuzzyHas("recpie", "recipe")).toBe(false);
  });

  it("finds a close match past a far one, and short words only as written", () => {
    expect(fuzzyHas("blog", "b, then later a bl0og")).toBe(true);
    expect(fuzzyHas("ab", "a b")).toBe(false);
    expect(fuzzyHas("ab", "cab")).toBe(true);
  });

  it("reads =word as exact (case aside), and needs every word", () => {
    const w = readWords(["Framng", "=Tools", "="]);
    expect(w).toEqual({ fuzzy: ["framng"], exact: ["tools"] });
    expect(hasWords(w, "framing: tools first")).toBe(true);
    expect(hasWords(w, "framing: tols first")).toBe(false);
    expect(hasWords(readWords(["=framng"]), "framing")).toBe(false);
  });
});

describe("a name typed word by word", () => {
  it("each word starts the name's next word, in order", () => {
    expect(startsWords("skill pr", "skill practice")).toBe(true);
    expect(startsWords("spring pro", "Spring 2027 project roadmap")).toBe(true);
    expect(startsWords("spring 2027", "Spring 2027 project roadmap")).toBe(true);
  });

  it("not out of order, nor prose after the name", () => {
    expect(startsWords("practice skill", "skill practice")).toBe(false);
    expect(startsWords("research to do", "research")).toBe(false);
  });
});
