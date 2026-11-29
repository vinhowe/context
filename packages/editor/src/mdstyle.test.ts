import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { markdownTheme } from "./mdstyle";

describe("markdownTheme", () => {
  it("wraps lines like rendered HTML prose instead of break-spaces", () => {
    const state = EditorState.create({ extensions: [markdownTheme] });
    const css = state
      .facet(EditorView.styleModule)
      .map((mod) => mod.getRules())
      .join("\n");
    expect(css).toMatch(/\.cm-lineWrapping\s*\{[^}]*white-space:\s*pre-wrap/);
    expect(css).toMatch(/\.cm-lineWrapping\s*\{[^}]*word-break:\s*normal/);
  });
});
