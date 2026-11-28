import { EditorState, type Range } from "@codemirror/state";
import type { Decoration } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import {
  extractMathPlaceholders,
  findMathSpans,
  findUnclosedDisplayMath,
  renderKatex,
  restoreMathPlaceholders,
} from "./math";
import { collectMathDecorations } from "./mdmath";
import { MathWidget } from "./mdwidgets";

interface WidgetDecoSpec {
  readonly widget?: unknown;
  readonly block?: boolean;
  readonly side?: number;
}

function decoSpec(d: Range<Decoration> | undefined): WidgetDecoSpec {
  return (d?.value.spec ?? {}) as WidgetDecoSpec;
}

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

describe("findUnclosedDisplayMath & live math preview", () => {
  it("finds unclosed $$ display math while typing and ignores code blocks", () => {
    const doc = "Check:\n$$\\frac{1}{2}";
    const span = findUnclosedDisplayMath(doc, doc.length);
    expect(span).toEqual({ from: 7, to: doc.length, latex: "\\frac{1}{2}", display: true });

    const inCode = "```\n$$x^2";
    expect(findUnclosedDisplayMath(inCode, inCode.length)).toBeNull();
    expect(findUnclosedDisplayMath("$$x^2$$ tail", 12)).toBeNull();
  });

  it("renders untouched inline math on the same line and shows inline preview at span.to for active single-$ math", () => {
    const doc = "Area $a^2$ and $b^2$ tail";
    const state = EditorState.create({ doc, selection: { anchor: 8 } }); // inside $a^2$ (span 5..10)
    const res = collectMathDecorations({
      state,
      focused: true,
      enabled: true,
      touched: (from, to) => state.selection.ranges.some((r) => r.from <= to && r.to >= from),
      htmlRanges: [],
    });
    // $b^2$ on the same line is untouched -> replaced inline immediately
    expect(res.ranges).toEqual([{ from: 15, to: 20 }]);
    expect(res.decos).toHaveLength(3);

    const preview = res.decos.find((d) => d.from === d.to);
    const previewSpec = decoSpec(preview);
    expect(preview).toBeDefined();
    expect(preview?.from).toBe(10); // right after closing `$` of `$a^2$`, not endLine.to (25)
    expect(previewSpec.block).toBeUndefined();
    expect(previewSpec.side).toBe(1);
    expect(previewSpec.widget).toBeInstanceOf(MathWidget);
    expect(previewSpec.widget).toMatchObject({ latex: "a^2", display: false, isPreview: true });

    const replaced = res.decos.find((d) => d.from === 15 && d.to === 20);
    const replacedSpec = decoSpec(replaced);
    expect(replacedSpec.widget).toMatchObject({ latex: "b^2", display: false, isPreview: false });
    expect(replacedSpec.block).toBeUndefined();
  });

  it("allows multiple active single-$ inline previews on the same line", () => {
    const doc = "Sum $a^2$ + $b^2$";
    const state = EditorState.create({ doc, selection: { anchor: 5, head: 16 } }); // touches both spans
    const res = collectMathDecorations({
      state,
      focused: true,
      enabled: true,
      touched: (from, to) => state.selection.ranges.some((r) => r.from <= to && r.to >= from),
      htmlRanges: [],
    });
    const previews = res.decos.filter((d) => d.from === d.to);
    expect(previews).toHaveLength(2);
    expect(previews.map((d) => d.from)).toEqual([9, 17]);
    expect(previews.every((d) => !decoSpec(d).block)).toBe(true);
  });

  it("emits a block preview widget at endLine.to for active double-$$ display math", () => {
    const doc = "Check $$\\frac{1}{2}$$ done";
    const state = EditorState.create({ doc, selection: { anchor: 10 } }); // inside $$...$$ (6..21)
    const res = collectMathDecorations({
      state,
      focused: true,
      enabled: true,
      touched: (from, to) => state.selection.ranges.some((r) => r.from <= to && r.to >= from),
      htmlRanges: [],
    });
    expect(res.ranges).toEqual([]);
    const preview = res.decos.find((d) => d.from === d.to);
    const previewSpec = decoSpec(preview);
    expect(preview).toBeDefined();
    expect(preview?.from).toBe(doc.length); // endLine.to
    expect(previewSpec.block).toBe(true);
    expect(previewSpec.side).toBe(1);
    expect(previewSpec.widget).toMatchObject({ latex: "\\frac{1}{2}", display: true, isPreview: true });
  });
});
