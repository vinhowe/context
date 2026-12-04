/**
 * Pure helpers for GitHub-style `#ctx-xxxxxx` issue references:
 * code/URL exclusion scanning, `#` autocomplete query detection, fuzzy candidate ranking,
 * document replacement edits, popup positioning, and reference extraction.
 */
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { normalizeIssueId, type Issue, type IssueStatus } from "@context/issues/core";

import { fuzzyMatch } from "@context/ui/keys";
import type { TextEdit } from "./issueAttachments";
import { issueStatusLabel } from "./issues-helpers";

export const ISSUE_REF_TOKEN_RE = /#((?:ctx|i)-[a-z0-9]{6})/gi;
export const ISSUE_REF_PREFIX_RE = /#(?:ctx|i)-/i;
const ACTIVE_HASH_RE = /#([^\s#]*)$/;
const WORD_CHAR_AFTER = /[a-z0-9_-]/i;
const VALID_HASH_LEAD = /^[\s([{'"\u2014\u2013]$/;
const INVALID_SPAN_LEAD = /[a-z0-9_/#:=]/i;
const URL_SPAN_RE = /https?:\/\/[^\s<>()[\]]+/gi;
const FENCE_LINE_RE = /^[ \t]{0,3}(`{3,}|~{3,})/;

interface TextRange {
  readonly from: number;
  readonly to: number;
}

export interface ActiveIssueRefQuery {
  readonly from: number;
  readonly to: number;
  readonly query: string;
}

export interface IssueRefSpan {
  readonly from: number;
  readonly to: number;
  readonly id: string;
}

export interface IssueRefMeta {
  readonly id: string;
  readonly title: string;
  readonly status: IssueStatus;
  readonly app?: string | undefined;
}

export interface PopupAnchorCoords {
  readonly left: number;
  readonly top: number;
  readonly bottom?: number | undefined;
  readonly above: boolean;
}

function isClosingFence(line: string, match: RegExpExecArray, fenceChar: string, fenceLen: number): boolean {
  const marker = match[1] ?? "";
  return marker.startsWith(fenceChar) && marker.length >= fenceLen && line.slice(match[0].length).trim() === "";
}

function scanFencedCodeRanges(text: string): TextRange[] {
  const ranges: TextRange[] = [];
  let offset = 0;
  let openStart = -1;
  let fenceChar = "";
  let fenceLen = 0;

  for (const line of text.split("\n")) {
    const lineEnd = offset + line.length;
    const match = FENCE_LINE_RE.exec(line);
    if (openStart < 0 && match?.[1]) {
      openStart = offset;
      fenceChar = match[1].charAt(0);
      fenceLen = match[1].length;
    } else if (openStart >= 0 && match && isClosingFence(line, match, fenceChar, fenceLen)) {
      ranges.push({ from: openStart, to: lineEnd });
      openStart = -1;
    }
    offset = lineEnd + 1;
  }
  if (openStart >= 0) ranges.push({ from: openStart, to: text.length });
  return ranges;
}

function insideAny(pos: number, ranges: readonly TextRange[]): boolean {
  return ranges.some((r) => pos >= r.from && pos < r.to);
}

function scanInlineCodeRanges(text: string, fenced: readonly TextRange[]): TextRange[] {
  const ranges: TextRange[] = [];
  let i = 0;
  while (i < text.length) {
    if (text.charAt(i) !== "`" || insideAny(i, fenced)) {
      i += 1;
      continue;
    }
    let ticks = 1;
    while (text.charAt(i + ticks) === "`") ticks += 1;
    const delim = "`".repeat(ticks);
    const close = text.indexOf(delim, i + ticks);
    if (close < 0) {
      const lineEnd = text.indexOf("\n", i + ticks);
      ranges.push({ from: i, to: lineEnd < 0 ? text.length : lineEnd });
      i = lineEnd < 0 ? text.length : lineEnd + 1;
      continue;
    }
    ranges.push({ from: i, to: close + ticks });
    i = close + ticks;
  }
  return ranges;
}

function findExcludedRanges(text: string): TextRange[] {
  const fenced = scanFencedCodeRanges(text);
  const inlineCode = scanInlineCodeRanges(text, fenced);
  const urls: TextRange[] = [];
  for (const match of text.matchAll(URL_SPAN_RE)) {
    urls.push({ from: match.index, to: match.index + match[0].length });
  }
  return [...fenced, ...inlineCode, ...urls];
}

function validHashTrigger(before: string, relIdx: number, query: string, nextChar: string): boolean {
  if (relIdx === 0 && query === "" && nextChar === " ") return false;
  return relIdx === 0 || VALID_HASH_LEAD.test(before.charAt(relIdx - 1));
}

/**
 * Find an active `#<query>` issue-reference trigger ending at cursor `head`.
 * Ignores `# ` markdown headings, `##` headings, `C#` / mid-word hashes, URLs, and code spans/blocks.
 */
export function findActiveIssueRefQuery(text: string, head: number): ActiveIssueRefQuery | null {
  const clamped = Math.max(0, Math.min(head, text.length));
  const nextChar = text.charAt(clamped);
  if (nextChar && WORD_CHAR_AFTER.test(nextChar)) return null;
  const lineStart = text.lastIndexOf("\n", clamped - 1) + 1;
  const before = text.slice(lineStart, clamped);
  const match = ACTIVE_HASH_RE.exec(before);
  if (!match) return null;
  const query = match[1] ?? "";
  if (!validHashTrigger(before, match.index, query, nextChar)) return null;
  const from = lineStart + match.index;
  return insideAny(from, findExcludedRanges(text)) ? null : { from, to: clamped, query };
}

function validSpanBoundaries(text: string, from: number, to: number): boolean {
  const prev = from > 0 ? text.charAt(from - 1) : "";
  const next = to < text.length ? text.charAt(to) : "";
  return !(prev && INVALID_SPAN_LEAD.test(prev)) && !(next && WORD_CHAR_AFTER.test(next));
}

/** Find all valid `#ctx-xxxxxx` (and legacy `#i-xxxxxx`) reference spans in `text`, excluding code spans, fenced blocks, and URLs. */
export function findIssueRefSpans(text: string): IssueRefSpan[] {
  if (!text.includes("#")) return [];
  const excluded = findExcludedRanges(text);
  const spans: IssueRefSpan[] = [];
  for (const match of text.matchAll(ISSUE_REF_TOKEN_RE)) {
    const rawId = (match[1] ?? "").toLowerCase();
    const id = rawId ? normalizeIssueId(rawId) : "";
    const from = match.index;
    const to = from + match[0].length;
    if (!id || insideAny(from, excluded) || !validSpanBoundaries(text, from, to)) continue;
    spans.push({ from, to, id });
  }
  return spans;
}

/** Extract unique lowercase canonical issue IDs (`ctx-xxxxxx`) referenced in `text`, in order of appearance. */
export function extractIssueRefs(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const span of findIssueRefSpans(text)) {
    if (seen.has(span.id)) continue;
    seen.add(span.id);
    out.push(span.id);
  }
  return out;
}

const STATUS_PRIORITY: Record<IssueStatus, number> = {
  in_progress: 8,
  open: 7,
  verify: 6,
  later: 2,
  closed: -4,
  dismissed: -6,
};

function scoreIssueId(issueId: string, needle: string): number | null {
  const lowerId = issueId.toLowerCase();
  const shortId = lowerId.replace(/^(?:ctx|i)-/, "");
  if (lowerId === needle || shortId === needle) return 1000;
  if (lowerId.startsWith(needle) || shortId.startsWith(needle)) return 400 - needle.length;
  const fuzzy = fuzzyMatch(lowerId, needle);
  return fuzzy ? fuzzy.score + 12 : null;
}

function scoreIssueCandidate(issue: Issue, needle: string): number | null {
  let best = scoreIssueId(issue.id, needle);
  const titleMatch = fuzzyMatch(issue.title, needle);
  if (titleMatch) best = Math.max(best ?? -Infinity, titleMatch.score + 4);
  const metaText = [issue.id, issue.title, issue.app, ...issue.tags].filter(Boolean).join(" ");
  const metaMatch = fuzzyMatch(metaText, needle);
  if (metaMatch) best = Math.max(best ?? -Infinity, metaMatch.score);
  return best === null ? null : best + STATUS_PRIORITY[issue.status];
}

const MAX_CANDIDATES = 10;

/**
 * Rank issue candidates for the `#` picker:
 * excludes `currentIssueId`, boosts active/open/verify over closed/dismissed,
 * and fuzzy matches on ID, short hex, title, app, and tags.
 */
export function buildIssueRefCandidates(
  byId: ReadonlyMap<string, Issue>,
  currentIssueId: string | null,
  query: string,
): readonly Issue[] {
  const pool = [...byId.values()].filter((issue) => issue.id !== currentIssueId);
  const needle = query.trim().toLowerCase().replace(/^#/, "");
  if (!needle) {
    pool.sort(
      (a, b) => STATUS_PRIORITY[b.status] - STATUS_PRIORITY[a.status] || b.updatedAt.localeCompare(a.updatedAt),
    );
    return pool.slice(0, MAX_CANDIDATES);
  }
  const scored: { readonly issue: Issue; readonly score: number }[] = [];
  for (const issue of pool) {
    const score = scoreIssueCandidate(issue, needle);
    if (score !== null) scored.push({ issue, score });
  }
  scored.sort((a, b) => b.score - a.score || b.issue.updatedAt.localeCompare(a.issue.updatedAt));
  return scored.slice(0, MAX_CANDIDATES).map((entry) => entry.issue);
}

/** Format a clean, dot-free hover tooltip for an issue reference chip. */
export function formatIssueRefTooltip(id: string, issue?: IssueRefMeta): string {
  if (!issue) return `#${id}`;
  const status = issueStatusLabel(issue.status);
  const meta = issue.app ? `${status}, ${issue.app}` : status;
  return `#${issue.id} — ${issue.title} (${meta})`;
}

/** Compute the replacement edit when selecting an issue from the `#` autocomplete popup. */
export function issueRefReplacement(doc: string, query: ActiveIssueRefQuery, issueId: string): TextEdit {
  const token = `#${issueId}`;
  const hasSpace = doc.charAt(query.to) === " ";
  const insert = hasSpace ? token : `${token} `;
  return { from: query.from, to: query.to, insert, anchor: query.from + token.length + 1 };
}

/** Anchor coordinates for a CM6 popup inside `wrapEl`, flipping above when near viewport bottom. */
export function popupAnchorCoords(
  view: EditorView | undefined,
  wrapEl: HTMLElement | undefined,
  from: number,
  size: { readonly width: number; readonly maxHeight: number } = { width: 320, maxHeight: 260 },
): PopupAnchorCoords | null {
  const coords = view?.coordsAtPos(from);
  if (!coords || !wrapEl) return null;
  const rect = wrapEl.getBoundingClientRect();
  const left = Math.max(0, Math.min(Math.round(coords.left - rect.left), Math.max(0, rect.width - size.width)));
  const spaceBelow = typeof window === "undefined" ? size.maxHeight : window.innerHeight - coords.bottom;
  const above = spaceBelow < size.maxHeight && coords.top > spaceBelow;
  if (above) {
    return { left, top: 0, bottom: Math.max(0, Math.round(rect.bottom - coords.top) + 4), above: true };
  }
  return { left, top: Math.max(24, Math.round(coords.bottom - rect.top)), above: false };
}

/** CM6 update listener that reports the active `#` issue-reference query at the primary cursor. */
export function createIssueRefQueryExtension(onQuery: (query: ActiveIssueRefQuery | null) => void): Extension {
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
    onQuery(findActiveIssueRefQuery(update.state.doc.toString(), sel.head));
  });
}
