// HTML in markdown, in live preview (mdlive.ts): as Obsidian does it, the lines an HTML block or
// tag is on show rendered (as the row shows them, through md.ts's sanitizer) while the cursor is
// on none of them, and as written once it is. Whole lines, so any markdown around a tag renders
// with it, and nothing else of the live preview is drawn inside them.
import type { EditorState, Range } from "@codemirror/state";
import { Decoration, WidgetType } from "@codemirror/view";
import type { SyntaxNodeRef } from "@lezer/common";
import { renderMarkdown } from "./md";

/** The source of some lines, rendered. */
class Html extends WidgetType {
  constructor(readonly source: string) {
    super();
  }
  override eq(other: Html): boolean {
    return other.source === this.source;
  }
  override toDOM(): HTMLElement {
    const el = document.createElement("span");
    el.className = "prose-entry cm-md-html";
    // (Sanitized by DOMPurify in md.ts.)
    el.innerHTML = renderMarkdown(this.source);
    return el;
  }
}

const HTML_NODES = new Set(["HTMLBlock", "HTMLTag", "CommentBlock", "Comment"]);

/** Is this node HTML (a block, or a tag inside a line)? */
export const isHtml = (n: SyntaxNodeRef): boolean => HTML_NODES.has(n.name);

/** The whole lines a node is on. */
export function linesOf(state: EditorState, n: SyntaxNodeRef): { from: number; to: number } {
  return { from: state.doc.lineAt(n.from).from, to: state.doc.lineAt(n.to).to };
}

/** The lines, rendered in place of their text. */
export const htmlLines = (state: EditorState, from: number, to: number): Range<Decoration> =>
  // (Inline, not a block: the cursor can land at it, j or k, and then it's shown as written.)
  Decoration.replace({ widget: new Html(state.sliceDoc(from, to)) }).range(from, to);
