import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState, Extension, Transaction } from "@codemirror/state";
import type { SyntaxNodeRef } from "@lezer/common";

export interface MarkdownHeadingToken {
  readonly lineFrom: number;
  readonly lineTo: number;
  readonly level: number;
  readonly markerFrom: number;
  readonly markerTo: number;
}

export interface MarkdownBulletToken {
  readonly lineFrom: number;
  readonly lineTo: number;
  readonly markerFrom: number;
  readonly markerTo: number;
}

export interface MarkdownInlineToken {
  readonly kind: "code" | "bold" | "italic";
  readonly from: number;
  readonly to: number;
  readonly innerFrom: number;
  readonly innerTo: number;
}

export interface MarkdownAstTokens {
  readonly headings: readonly MarkdownHeadingToken[];
  readonly bullets: readonly MarkdownBulletToken[];
  readonly inlines: readonly MarkdownInlineToken[];
}

const INLINE_KINDS: Readonly<Record<string, MarkdownInlineToken["kind"]>> = {
  InlineCode: "code",
  StrongEmphasis: "bold",
  Emphasis: "italic",
};

/** Create the shared CommonMark Lezer parser extension without default editing keymaps. */
export function createMarkdownParser(): Extension {
  return markdown({ base: markdownLanguage, completeHTMLTags: false, addKeymap: false });
}

/** True when a transaction produced a newly parsed syntax tree. */
export function syntaxTreeChanged(tr: Transaction): boolean {
  return syntaxTree(tr.state) !== syntaxTree(tr.startState);
}

function includeTrailingSpace(state: EditorState, pos: number): number {
  return state.sliceDoc(pos, pos + 1) === " " ? pos + 1 : pos;
}

function collectHeading(state: EditorState, n: SyntaxNodeRef, out: MarkdownHeadingToken[]): void {
  const parent = n.node.parent;
  if (!parent?.name.startsWith("ATXHeading") || n.from !== parent.from) return;
  const level = Number(parent.name.slice("ATXHeading".length)) || 1;
  const line = state.doc.lineAt(n.from);
  out.push({
    lineFrom: line.from,
    lineTo: line.to,
    level,
    markerFrom: n.from,
    markerTo: includeTrailingSpace(state, n.to),
  });
}

function collectBullet(state: EditorState, n: SyntaxNodeRef, out: MarkdownBulletToken[]): void {
  if (n.node.parent?.parent?.name !== "BulletList") return;
  const line = state.doc.lineAt(n.from);
  out.push({
    lineFrom: line.from,
    lineTo: line.to,
    markerFrom: n.from,
    markerTo: includeTrailingSpace(state, n.to),
  });
}

function collectInline(n: SyntaxNodeRef, kind: MarkdownInlineToken["kind"], out: MarkdownInlineToken[]): void {
  const open = n.node.firstChild;
  const close = n.node.lastChild;
  if (!open || !close || open.from === close.from || close.from <= open.to) return;
  out.push({
    kind,
    from: n.from,
    to: n.to,
    innerFrom: open.to,
    innerTo: close.from,
  });
}

/** Walk the Lezer CommonMark syntax tree into headings, bullet markers, and inline emphasis/code spans. */
export function scanMarkdownTokens(state: EditorState): MarkdownAstTokens {
  const tree = ensureSyntaxTree(state, state.doc.length, 50) ?? syntaxTree(state);
  const headings: MarkdownHeadingToken[] = [];
  const bullets: MarkdownBulletToken[] = [];
  const inlines: MarkdownInlineToken[] = [];

  tree.iterate({
    enter: (n) => {
      if (n.name === "HeaderMark") {
        collectHeading(state, n, headings);
        return;
      }
      if (n.name === "ListMark") {
        collectBullet(state, n, bullets);
        return;
      }
      const inlineKind = INLINE_KINDS[n.name];
      if (inlineKind) collectInline(n, inlineKind, inlines);
    },
  });

  return { headings, bullets, inlines };
}
