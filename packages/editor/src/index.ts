import { syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { indentItem, insertNewlineContinueMarkup, markdownListKeymap, onListItem, outdentItem } from "./listindent.ts";
import {
  createLinkIconApplicator,
  createLinkPasteHandler,
  linksIn,
  linkText,
  titleLater,
  type FetchLinkIcon,
  type FetchLinkTitle,
} from "./links.ts";
import {
  extractMathPlaceholders,
  findMathSpans,
  renderKatex,
  restoreMathPlaceholders,
  type MathPlaceholder,
  type MathSpan,
} from "./math.ts";
import { livePreview, type LivePreviewOptions } from "./mdlive.ts";
import {
  createMarkdownParser,
  scanMarkdownTokens,
  syntaxTreeChanged,
  type MarkdownAstTokens,
  type MarkdownBulletToken,
  type MarkdownHeadingToken,
  type MarkdownInlineToken,
} from "./mdscan.ts";
import { Bullet, Check, markdownHighlight, markdownTheme } from "./mdstyle.ts";
import { createVimExtension, isAtVisualBoundary, type VimExtensionOptions } from "./vim.ts";

export interface MarkdownExtensionOptions extends LivePreviewOptions {
  /** Include Enter/Tab/Shift-Tab markdown list keymap (default `true`). */
  readonly listKeymap?: boolean | undefined;
}

/** Complete CodeMirror 6 markdown live-preview extension bundle. */
export function createMarkdownExtensions(options: MarkdownExtensionOptions = {}): Extension {
  return [
    createMarkdownParser(),
    syntaxHighlighting(markdownHighlight),
    livePreview(options),
    ...(options.listKeymap === false ? [] : [markdownListKeymap]),
    markdownTheme,
  ];
}

export {
  Bullet,
  Check,
  createLinkIconApplicator,
  createLinkPasteHandler,
  createMarkdownParser,
  createVimExtension,
  extractMathPlaceholders,
  findMathSpans,
  indentItem,
  insertNewlineContinueMarkup,
  isAtVisualBoundary,
  linksIn,
  linkText,
  livePreview,
  markdownHighlight,
  markdownListKeymap,
  markdownTheme,
  onListItem,
  outdentItem,
  renderKatex,
  restoreMathPlaceholders,
  scanMarkdownTokens,
  syntaxTreeChanged,
  titleLater,
  type FetchLinkIcon,
  type FetchLinkTitle,
  type LivePreviewOptions,
  type MarkdownAstTokens,
  type MarkdownBulletToken,
  type MarkdownHeadingToken,
  type MarkdownInlineToken,
  type MathPlaceholder,
  type MathSpan,
  type VimExtensionOptions,
};
