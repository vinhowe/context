import { describe, expect, it } from "vitest";
import { linksIn, linkText } from "./links";

describe("linksIn", () => {
  it("extracts URI list links while omitting comments", () => {
    expect(linksIn("# from a page\nhttps://a.example/x\r\nhttps://b.example/y", "")).toEqual([
      "https://a.example/x",
      "https://b.example/y",
    ]);
  });

  it("falls back to plain text when it is a single HTTP(S) URL", () => {
    expect(linksIn("", "  https://a.example/x  ")).toEqual(["https://a.example/x"]);
    expect(linksIn("", "some words, not a link")).toEqual([]);
    expect(linksIn("", "javascript:alert(1)")).toEqual([]);
  });
});

describe("linkText", () => {
  it("escapes markdown link bracket characters", () => {
    expect(linkText("[draft] notes \\ path")).toBe("\\[draft\\] notes \\\\ path");
  });
});
