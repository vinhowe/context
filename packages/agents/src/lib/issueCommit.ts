/**
 * Commit-style issue entry helpers: splitting line 1 (title) from the body, round-trip formatting,
 * a lightweight CM6 decoration for line 1, and a cursor watcher for `@` app mention autocomplete.
 */
import type { Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";

import { findActiveAtQuery, type ActiveAtQuery } from "./issueApps";

export interface ParsedIssueCommit {
  readonly title: string;
  readonly body: string;
}

/**
 * Split commit-style text into `{ title, body }`:
 * - First non-empty line is `title` (trimmed).
 * - Everything after that line, with leading blank lines and trailing whitespace removed, is `body`.
 * Supports both git-commit blank-line separation (`\n\n`) and single-newline (`\n`).
 */
export function parseIssueCommitText(raw: string): ParsedIssueCommit {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  const titleIndex = lines.findIndex((line) => line.trim().length > 0);
  if (titleIndex < 0) return { title: "", body: "" };
  const title = (lines[titleIndex] ?? "").trim();
  const rest = lines.slice(titleIndex + 1);
  let firstBody = 0;
  while (firstBody < rest.length && (rest[firstBody] ?? "").trim().length === 0) {
    firstBody += 1;
  }
  const body = rest.slice(firstBody).join("\n").trimEnd();
  return { title, body };
}

/** Combine an issue title and optional body into commit-style editor text. */
export function formatIssueCommitText(title: string, body?: string): string {
  const cleanTitle = title.trim();
  const cleanBody = body?.trim() ?? "";
  return cleanBody ? `${cleanTitle}\n\n${cleanBody}` : cleanTitle;
}

const titleLineDeco = Decoration.line({ class: "cm-commit-title" });

function buildTitleDecorations(view: EditorView): DecorationSet {
  if (view.state.doc.lines === 0) return Decoration.none;
  return Decoration.set([titleLineDeco.range(view.state.doc.line(1).from)]);
}

const commitTitlePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildTitleDecorations(view);
    }
    update(update: ViewUpdate): void {
      if (update.docChanged) this.decorations = buildTitleDecorations(update.view);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

const commitTitleTheme = EditorView.baseTheme({
  ".cm-commit-title": {
    fontWeight: "600",
  },
});

/** CM6 extension that styles line 1 as the commit-style issue title. */
export const commitTitleExtension: Extension = [commitTitlePlugin, commitTitleTheme];

/** CM6 update listener that reports the active `@` autocomplete query at the primary cursor. */
export function createAtMentionExtension(onQuery: (query: ActiveAtQuery | null) => void): Extension {
  return EditorView.updateListener.of((update) => {
    if (!update.docChanged && !update.selectionSet && !update.focusChanged) return;
    if (!update.view.hasFocus) {
      onQuery(null);
      return;
    }
    const sel = update.state.selection.main;
    if (!sel.empty) {
      onQuery(null);
      return;
    }
    onQuery(findActiveAtQuery(update.state.doc.toString(), sel.head));
  });
}
