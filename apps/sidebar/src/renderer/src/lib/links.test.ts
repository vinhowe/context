import { describe, expect, it } from "vitest";
import { linksIn } from "./links";

describe("the links in a drop", () => {
  it("the URI list's, comments left out", () => {
    expect(linksIn("# from a page\nhttps://a.example/x\r\nhttps://b.example/y", "")).toEqual([
      "https://a.example/x",
      "https://b.example/y",
    ]);
  });

  it("else the plain text, when it's one link", () => {
    expect(linksIn("", "  https://a.example/x  ")).toEqual(["https://a.example/x"]);
    expect(linksIn("", "some words, not a link")).toEqual([]);
  });
});
