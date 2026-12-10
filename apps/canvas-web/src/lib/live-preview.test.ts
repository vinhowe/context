import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EditorState } from "@codemirror/state";
import type { DecorationSet } from "@codemirror/view";
import { createMarkdownParser } from "@context/editor";
import {
  buildLiveDecorations,
  createLivePreviewExtensions,
  type LivePreviewConfig,
  livePreviewPresentationEffect,
} from "./live-preview.ts";
import { LiveMathWidget } from "./live-preview-math.ts";
import { buildLivePreviewTheme } from "./live-preview-theme.ts";

const TEST_CONFIG: LivePreviewConfig = {
  layoutMath: () => null,
  zoom: 1,
  style: {
    font: "sans",
    base_font_size: 14,
    align: "left",
    chrome: "card",
    sizing: "auto_height",
  },
  vimMode: false,
  onClose: () => undefined,
};

interface CollectedDeco {
  from: number;
  to: number;
  className: string | undefined;
  widget: unknown;
  block: boolean | undefined;
}

function collectDecos(set: DecorationSet, docLen: number): CollectedDeco[] {
  const out: CollectedDeco[] = [];
  set.between(0, docLen, (from, to, value) => {
    const spec = value.spec as {
      class?: string;
      widget?: unknown;
      block?: boolean;
    };
    out.push({ from, to, className: spec.class, widget: spec.widget, block: spec.block });
  });
  return out;
}

void describe("live-preview AST & math decorations", () => {
  void it("decorates headings, bullets, bold, italic, and inline code from the CommonMark AST", () => {
    const doc = ["# Heading", "- bullet", "Text **bold** *italic* `code`", "tail"].join("\n");
    // Caret on last line ("tail") so all earlier markup is inactive/hidden.
    const state = EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [createMarkdownParser()],
    });

    const decos = collectDecos(buildLiveDecorations(state, TEST_CONFIG), doc.length);

    assert.ok(decos.some((d) => d.from === 0 && d.to === 0 && d.className === "cm-lp-h1"));
    assert.ok(decos.some((d) => d.from === 0 && d.to === 2 && d.className === undefined)); // hidden "# "
    assert.ok(decos.some((d) => doc.slice(d.from, d.to) === "- " && d.className === "cm-lp-bullet"));
    assert.ok(decos.some((d) => doc.slice(d.from, d.to) === "bold" && d.className === "font-semibold"));
    assert.ok(decos.some((d) => doc.slice(d.from, d.to) === "italic" && d.className === "italic"));
    assert.ok(decos.some((d) => doc.slice(d.from, d.to) === "code" && d.className === "cm-lp-code"));
  });

  void it("reveals syntax marks when selection overlaps heading or inline emphasis", () => {
    const doc = "# Title\n**bold**";
    const headingState = EditorState.create({
      doc,
      selection: { anchor: 3 },
      extensions: [createMarkdownParser()],
    });
    const headingDecos = collectDecos(buildLiveDecorations(headingState, TEST_CONFIG), doc.length);
    assert.ok(headingDecos.some((d) => d.from === 0 && d.to === 2 && d.className === "cm-lp-syntax"));

    const boldState = EditorState.create({
      doc,
      selection: { anchor: doc.indexOf("bold") + 1 },
      extensions: [createMarkdownParser()],
    });
    const boldDecos = collectDecos(buildLiveDecorations(boldState, TEST_CONFIG), doc.length);
    assert.ok(boldDecos.some((d) => doc.slice(d.from, d.to) === "**" && d.className === "cm-lp-syntax"));
  });

  void it("replaces untouched math with LiveMathWidget and ignores currency or code-block math", () => {
    const doc = "Costs $5 and $10, math $a_1 + b_2$, code `$x^2$`\n$$\n\\frac{1}{2}\n$$\nend";
    const state = EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [createMarkdownParser()],
    });
    const decos = collectDecos(buildLiveDecorations(state, TEST_CONFIG), doc.length);
    const mathWidgets = decos.filter((d) => d.widget instanceof LiveMathWidget);

    assert.equal(mathWidgets.length, 2);
    assert.equal((mathWidgets[0]!.widget as LiveMathWidget).latex, "a_1 + b_2");
    assert.equal((mathWidgets[0]!.widget as LiveMathWidget).display, false);
    assert.equal((mathWidgets[1]!.widget as LiveMathWidget).latex, "\\frac{1}{2}");
    assert.equal((mathWidgets[1]!.widget as LiveMathWidget).display, true);
    assert.equal(mathWidgets[1]!.block, true);
    // Underscores inside math must not emit italic decorations.
    assert.equal(
      decos.some((d) => d.className === "italic"),
      false,
    );
  });

  void it("keeps serif headings in the editor's serif voice rather than overriding to sans", () => {
    const ext = buildLivePreviewTheme(1, {
      font: "serif",
      base_font_size: 16,
      align: "left",
      chrome: "card",
      sizing: "auto_height",
    });
    const serialized = JSON.stringify(ext);
    assert.match(serialized, /var\(--font-serif\)/);
    assert.doesNotMatch(serialized, /var\(--font-sans\)/);
    assert.match(serialized, /line-height:\s*inherit/);
    assert.match(serialized, /white-space:\s*pre-wrap/);
    assert.match(serialized, /word-break:\s*normal/);
  });

  void it("reconfigures font size, wrapping, and zoom in-place via presentationCompartment without losing doc or caret", () => {
    let closed = false;
    const state0 = EditorState.create({
      doc: "",
      selection: { anchor: 0 },
      extensions: createLivePreviewExtensions({
        ...TEST_CONFIG,
        style: { ...TEST_CONFIG.style, chrome: "loose", sizing: "auto_width", base_font_size: 16 },
        onClose: () => {
          closed = true;
        },
      }),
    });
    const tr = state0.update({
      effects: livePreviewPresentationEffect({
        layoutMath: TEST_CONFIG.layoutMath,
        zoom: 1.5,
        style: { ...TEST_CONFIG.style, chrome: "loose", sizing: "auto_height", base_font_size: 32, font: "serif" },
      }),
    });
    assert.equal(closed, false);
    assert.equal(tr.state.doc.toString(), "");
    assert.equal(tr.state.selection.main.head, 0);
  });
});
