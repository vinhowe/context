import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { createMarkdownParser, scanMarkdownTokens } from "./mdscan";

describe("scanMarkdownTokens", () => {
  it("extracts headings, bullet lists, and inline code/bold/italic spans from the Lezer AST", () => {
    const doc = [
      "# Title",
      "## Sub",
      "- item with `code`, **bold**, and *italic*",
      "```",
      "# not a heading",
      "```",
    ].join("\n");
    const state = EditorState.create({ doc, extensions: [createMarkdownParser()] });
    const tokens = scanMarkdownTokens(state);

    expect(tokens.headings.map((h) => ({ level: h.level, marker: doc.slice(h.markerFrom, h.markerTo) }))).toEqual([
      { level: 1, marker: "# " },
      { level: 2, marker: "## " },
    ]);

    expect(tokens.bullets.map((b) => doc.slice(b.markerFrom, b.markerTo))).toEqual(["- "]);

    expect(
      tokens.inlines.map((span) => ({
        kind: span.kind,
        raw: doc.slice(span.from, span.to),
        inner: doc.slice(span.innerFrom, span.innerTo),
      })),
    ).toEqual([
      { kind: "code", raw: "`code`", inner: "code" },
      { kind: "bold", raw: "**bold**", inner: "bold" },
      { kind: "italic", raw: "*italic*", inner: "italic" },
    ]);
  });

  it("ignores markdown markers inside inline code spans and escaped characters", () => {
    const doc = "Code `**not bold**` and \\*not italic\\*";
    const state = EditorState.create({ doc, extensions: [createMarkdownParser()] });
    const tokens = scanMarkdownTokens(state);

    expect(tokens.inlines.map((s) => ({ kind: s.kind, inner: doc.slice(s.innerFrom, s.innerTo) }))).toEqual([
      { kind: "code", inner: "**not bold**" },
    ]);
  });
});
