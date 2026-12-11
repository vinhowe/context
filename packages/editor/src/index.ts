import { syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { markdownFormatKeymap } from "./format.ts";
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
import {
  computeCharRaritySpans,
  readPendingCharFind,
  vimCharRarity,
  type CharFindKey,
  type CharRarityDirection,
  type CharRarityQuery,
  type CharRaritySpan,
  type CharRarityTier,
  type PendingCharFind,
  type VimCharRarityOptions,
} from "./vimCharRarity.ts";

export interface MarkdownExtensionOptions extends LivePreviewOptions {
  /** Include Enter/Tab/Shift-Tab markdown list keymap (default `true`). */
  readonly listKeymap?: boolean | undefined;
  /** Include Mod-b/i/e/k/Shift-x inline formatting keymap (default `true`). */
  readonly formatKeymap?: boolean | undefined;
}

/** Complete CodeMirror 6 markdown live-preview extension bundle. */
export function createMarkdownExtensions(options: MarkdownExtensionOptions = {}): Extension {
  return [
    createMarkdownParser(),
    syntaxHighlighting(markdownHighlight),
    livePreview(options),
    ...(options.listKeymap === false ? [] : [markdownListKeymap]),
    ...(options.formatKeymap === false ? [] : [markdownFormatKeymap]),
    markdownTheme,
  ];
}

export {
  Bullet,
  Check,
  computeCharRaritySpans,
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
  markdownFormatKeymap,
  markdownHighlight,
  markdownListKeymap,
  markdownTheme,
  onListItem,
  outdentItem,
  readPendingCharFind,
  renderKatex,
  restoreMathPlaceholders,
  scanMarkdownTokens,
  syntaxTreeChanged,
  titleLater,
  vimCharRarity,
  type CharFindKey,
  type CharRarityDirection,
  type CharRarityQuery,
  type CharRaritySpan,
  type CharRarityTier,
  type FetchLinkIcon,
  type FetchLinkTitle,
  type LivePreviewOptions,
  type MarkdownAstTokens,
  type MarkdownBulletToken,
  type MarkdownHeadingToken,
  type MarkdownInlineToken,
  type MathPlaceholder,
  type MathSpan,
  type PendingCharFind,
  type VimCharRarityOptions,
  type VimExtensionOptions,
};
