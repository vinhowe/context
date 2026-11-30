import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { indentItem, insertNewlineContinueMarkup, markdownListKeymap, onListItem, outdentItem } from "./listindent";
import {
  createLinkIconApplicator,
  createLinkPasteHandler,
  linksIn,
  linkText,
  titleLater,
  type FetchLinkIcon,
  type FetchLinkTitle,
} from "./links";
import {
  extractMathPlaceholders,
  findMathSpans,
  renderKatex,
  restoreMathPlaceholders,
  type MathPlaceholder,
  type MathSpan,
} from "./math";
import { livePreview, type LivePreviewOptions } from "./mdlive";
import { Bullet, Check, markdownHighlight, markdownTheme } from "./mdstyle";
import { createVimExtension, isAtVisualBoundary, type VimExtensionOptions } from "./vim";

export interface MarkdownExtensionOptions extends LivePreviewOptions {
  /** Include Enter/Tab/Shift-Tab markdown list keymap (default `true`). */
  readonly listKeymap?: boolean | undefined;
}

/** Complete CodeMirror 6 markdown live-preview extension bundle. */
export function createMarkdownExtensions(options: MarkdownExtensionOptions = {}): Extension {
  return [
    markdown({ base: markdownLanguage, completeHTMLTags: false, addKeymap: false }),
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
  titleLater,
  type FetchLinkIcon,
  type FetchLinkTitle,
  type LivePreviewOptions,
  type MathPlaceholder,
  type MathSpan,
  type VimExtensionOptions,
};
