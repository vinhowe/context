import { describe, expect, it } from "vitest";
import { renderMarkdown } from "./md";

describe("sidebar renderMarkdown", () => {
  it("renders inline and display KaTeX math without mangling underscores or currency", () => {
    const html = renderMarkdown("Area $a_1 + b_2$ costs $5 and $10.\n\n$$\\frac{1}{2}$$");
    expect(html).toContain("katex");
    expect(html).toContain("katex-display");
    expect(html).not.toContain("<em>");
    expect(html).toContain("$5 and $10");
  });

  it("rewrites asset: picture references to asset://", () => {
    const sha = "a".repeat(64);
    const html = renderMarkdown(`![shot](asset:${sha}.png)`);
    expect(html).toContain(`asset://${sha}.png`);
  });
});
