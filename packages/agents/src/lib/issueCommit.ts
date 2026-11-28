/**
 * Commit-style issue entry helpers: splitting line 1 (title) from the body, round-trip formatting,
 * a lightweight CM6 decoration for line 1, cursor watcher for `@` mentions, and prompt form helpers.
 */
import type { Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";

import { findActiveAtQuery, stripLeadingAppPrefix, type ActiveAtQuery, type IssueAppId } from "./issueApps";
import type { IssuePromptMode } from "./issues-helpers";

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

export type MentionKeyAction = "next" | "prev" | "pick" | "dismiss" | "pass";

const CTRL_MENTION_KEYS: Record<string, MentionKeyAction> = {
  j: "next",
  n: "next",
  k: "prev",
  p: "prev",
  "[": "dismiss",
};

const PLAIN_MENTION_KEYS: Record<string, MentionKeyAction> = {
  ArrowDown: "next",
  ArrowUp: "prev",
  Tab: "pick",
  Enter: "pick",
  Escape: "dismiss",
};

/** Decide how a keydown interacts with an open `@` mention autocomplete popup. */
export function mentionKeyAction(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">,
): MentionKeyAction {
  if (event.metaKey || event.altKey) return "pass";
  const table = event.ctrlKey ? CTRL_MENTION_KEYS : PLAIN_MENTION_KEYS;
  return table[event.key] ?? "pass";
}

/**
 * Compute the document edit when selecting an app mention:
 * - At start of line 1 (`from === 0`), remove the leading `@query` so line 1 stays a clean title.
 * - Elsewhere, replace `@query` with `@<mention> ` so mid-sentence references stay natural.
 */
export function mentionReplacement(
  doc: string,
  query: ActiveAtQuery,
  mention: string,
): { readonly from: number; readonly to: number; readonly insert: string; readonly anchor: number } {
  if (query.from === 0) {
    const eatSpace = doc.charAt(query.to) === " " ? 1 : 0;
    return { from: 0, to: query.to + eatSpace, insert: "", anchor: 0 };
  }
  const hasSpace = doc.charAt(query.to) === " ";
  const insert = hasSpace ? mention : `${mention} `;
  return { from: query.from, to: query.to, insert, anchor: query.from + mention.length + 1 };
}

export function initialTextForMode(mode: IssuePromptMode): string {
  return mode.kind === "edit" ? formatIssueCommitText(mode.title, mode.body) : "";
}

export function initialAppForMode(mode: IssuePromptMode): IssueAppId | null {
  if (mode.kind === "new") return mode.defaultApp ?? null;
  if (mode.kind === "edit") return mode.app ?? null;
  return null;
}

export function resolveIssueCommit(
  raw: string,
  commitMode: boolean,
  explicitApp: IssueAppId | null,
): { readonly title: string; readonly body: string; readonly app: IssueAppId | null } {
  if (!commitMode) return { title: raw.trim(), body: "", app: null };
  const parsed = parseIssueCommitText(raw);
  const extracted = explicitApp === null ? stripLeadingAppPrefix(parsed.title) : null;
  return {
    title: (extracted ? extracted.title : parsed.title).trim(),
    body: parsed.body,
    app: explicitApp ?? extracted?.app ?? null,
  };
}

export function promptHeading(mode: IssuePromptMode, blockedBySelected: boolean): string {
  if (mode.kind === "new") {
    return blockedBySelected && mode.blocker ? `New issue (blocked by ${mode.blocker.id})` : "New issue";
  }
  if (mode.kind === "edit") return `Edit ${mode.issueId}`;
  if (mode.kind === "reject") return `Reject ${mode.issueId} (${mode.title})`;
  return `Note on ${mode.issueId}`;
}

export function promptPlaceholder(mode: IssuePromptMode): string {
  if (mode.kind === "reject") return "Reason for reopening (type ![ to cite an image, ⌘V to paste)";
  if (mode.kind === "note") return "Add a note (Markdown, ![ to cite an image, ⌘V to paste)";
  return "Issue title (or @canvas title), blank line for Markdown details";
}

export function promptSubmitLabel(mode: IssuePromptMode, later: boolean): string {
  if (mode.kind === "reject") return "Reopen";
  if (mode.kind === "note") return "Add note";
  if (mode.kind === "edit") return "Save";
  return later ? "Park" : "Create";
}

/** Anchor coordinates for the `@` autocomplete popover inside `wrapEl`, clamped to stay in view. */
export function mentionPopupCoords(
  view: EditorView | undefined,
  wrapEl: HTMLElement | undefined,
  from: number,
): { readonly left: number; readonly top: number } | null {
  const coords = view?.coordsAtPos(from);
  if (!coords || !wrapEl) return null;
  const rect = wrapEl.getBoundingClientRect();
  return {
    left: Math.max(0, Math.min(Math.round(coords.left - rect.left), Math.max(0, rect.width - 220))),
    top: Math.max(24, Math.round(coords.bottom - rect.top)),
  };
}
