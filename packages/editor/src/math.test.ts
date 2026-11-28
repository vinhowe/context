import { describe, expect, it } from "vitest";
import { extractMathPlaceholders, findMathSpans, renderKatex, restoreMathPlaceholders } from "./math";

describe("findMathSpans", () => {
  it("finds inline and display math spans", () => {
    const text = "Euler's identity $e^{i\\pi} + 1 = 0$ and\n$$\n\\int_0^1 x^2 \\, dx = \\frac{1}{3}\n$$";
    const spans = findMathSpans(text);
    expect(spans).toHaveLength(2);
    expect(spans[0]).toMatchObject({ latex: "e^{i\\pi} + 1 = 0", display: false });
    expect(spans[1]).toMatchObject({ latex: "\\int_0^1 x^2 \\, dx = \\frac{1}{3}", display: true });
    expect(text.slice(spans[0]!.from, spans[0]!.to)).toBe("$e^{i\\pi} + 1 = 0$");
  });

  it("ignores currency amounts like $5 and $10", () => {
    expect(findMathSpans("It costs $5 and $10 today.")).toEqual([]);
    expect(findMathSpans("Between $5+$10 or $20.")).toEqual([]);
    expect(findMathSpans("Total is $ 5 + 5 $ with spaces.")).toEqual([]);
    expect(findMathSpans("Price $5 and then $x^2$ works.")).toEqual([
      { from: 18, to: 23, latex: "x^2", display: false },
    ]);
  });

  it("skips inline code spans and fenced code blocks", () => {
    const md = [
      "Shell var `$HOME` and ``$a + $b`` stay literal.",
      "```bash",
      "echo $FOO and $BAR",
      "$$not math$$",
      "```",
      "~~~",
      "$also_not_math$",
      "~~~",
      "Real math: $a_1 + a_2$.",
    ].join("\n");
    const spans = findMathSpans(md);
    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({ latex: "a_1 + a_2", display: false });
  });

  it("skips escaped dollar signs and preserves escaped dollars inside math", () => {
    expect(findMathSpans("Literal \\$5 and \\$10 and \\$x\\$")).toEqual([]);
    const spans = findMathSpans("Cost $\\$5 + \\$10$ total");
    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({ latex: "\\$5 + \\$10", display: false });
  });

  it("does not allow inline math to span blank lines", () => {
    expect(findMathSpans("Start $a + b\n\nc + d$ end")).toEqual([]);
    const multiline = findMathSpans("Inline $a +\nb$ ok");
    expect(multiline).toHaveLength(1);
    expect(multiline[0]).toMatchObject({ latex: "a +\nb", display: false });
  });
});

describe("renderKatex and placeholders", () => {
  it("renders inline and display LaTeX to KaTeX HTML", () => {
    const inlineHtml = renderKatex("x^2 + y^2", false);
    expect(inlineHtml).toContain("katex");
    expect(inlineHtml).not.toContain("katex-display");

    const displayHtml = renderKatex("\\frac{1}{2}", true);
    expect(displayHtml).toContain("katex-display");
  });

  it("falls back gracefully without throwing on invalid LaTeX", () => {
    const broken = renderKatex("\\undefinedmacro{", false);
    expect(broken).toContain("katex-error");
  });

  it("extracts and restores math placeholders without losing underscores or collision safety", () => {
    const src = "KATEXPH literal with $a_1 + b_2$ and $$c_3$$";
    const { text, tokens } = extractMathPlaceholders(src);
    expect(tokens).toHaveLength(2);
    expect(text).not.toContain("a_1");
    expect(text).toContain("KATEXPH literal");

    const restored = restoreMathPlaceholders(`<p>${text}</p>`, tokens);
    expect(restored).toContain("katex");
    expect(restored).toContain("katex-display");
    expect(restored).toContain("KATEXPH literal");
  });
});
