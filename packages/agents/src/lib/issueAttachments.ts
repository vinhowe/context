/**
 * Pure helpers for citing issue image attachments via standard markdown (`![caption](asset:<sha>.<ext>)`):
 * URI parsing/resolution, caption sanitization, `![` autocomplete query detection, candidate ranking,
 * cursor insertion edits, and asset reference extraction/rewriting.
 */
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { issueAssetUrl as buildIssueAssetUrl } from "@context/issues/client";
import type { Issue, IssueAttachment } from "@context/issues/core";

import { fuzzyMatch } from "@context/ui/keys";

/** Standard content-addressed issue asset URI (`asset:<64-hex>.<ext>`). */
export const ASSET_URI_RE = /^asset:([a-f0-9]{64}\.[a-z0-9]{1,8})$/i;

const ASSET_CITATION_RE = /!\[[^\]\n]*\]\(asset:([a-f0-9]{64})\.([a-z0-9]{1,8})\)/gi;
const HTTP_URL_RE = /^https?:\/\//i;

export interface ParsedAssetUri {
  readonly sha: string;
  readonly ext: string;
  readonly name: string;
}

export interface PendingAttachmentRef {
  readonly sha: string;
  readonly ext: string;
  readonly caption?: string | undefined;
  readonly previewUrl?: string | undefined;
}

export interface ActiveImageCiteQuery {
  readonly from: number;
  readonly to: number;
  readonly query: string;
}

type AttachmentCandidateSource = "pending" | "current" | "other";

export interface AttachmentCandidate {
  readonly sha: string;
  readonly ext: string;
  readonly name: string;
  readonly caption?: string | undefined;
  readonly label: string;
  readonly source: AttachmentCandidateSource;
  readonly issueId?: string | undefined;
  readonly issueTitle?: string | undefined;
  readonly previewUrl?: string | undefined;
}

export interface TextEdit {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
  readonly anchor: number;
}

/** Parse `asset:<sha>.<ext>` into normalized lowercase `{ sha, ext, name }`, or `null`. */
export function parseAssetUri(address: string): ParsedAssetUri | null {
  const match = ASSET_URI_RE.exec(address.trim());
  const rawName = match?.[1];
  if (!rawName) return null;
  const name = rawName.toLowerCase();
  const dot = name.indexOf(".");
  return { sha: name.slice(0, dot), ext: name.slice(dot + 1), name };
}

/**
 * Resolve an `asset:<sha>.<ext>` URI (or pass through `https?://`) to a displayable image URL.
 * Optional `localUrls` maps `<sha>.<ext>` to a blob preview URL for freshly pasted/offline shots.
 */
export function issueAssetUrl(
  address: string,
  baseUrl: string,
  localUrls?: ReadonlyMap<string, string>,
): string | undefined {
  const trimmed = address.trim();
  if (HTTP_URL_RE.test(trimmed)) return trimmed;
  const parsed = parseAssetUri(trimmed);
  if (!parsed) return undefined;
  const local = localUrls?.get(parsed.name);
  if (local) return local;
  return buildIssueAssetUrl(baseUrl.trim(), parsed.name);
}

/** Strip brackets and newlines from a caption so it stays valid inside `![caption](...)`. */
export function sanitizeCaption(caption?: string): string {
  if (!caption) return "";
  return caption
    .replace(/[\r\n]+/g, " ")
    .replace(/[[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Format an attachment as a standard markdown image citation `![caption](asset:<sha>.<ext>)`. */
export function formatAttachmentCitation(att: {
  readonly sha: string;
  readonly ext: string;
  readonly caption?: string | undefined;
}): string {
  const clean = sanitizeCaption(att.caption);
  return `![${clean}](asset:${att.sha.toLowerCase()}.${att.ext.toLowerCase()})`;
}

/** Extract all unique `asset:<sha>.<ext>` image citations referenced in markdown text, in order. */
export function extractAssetRefs(text: string): IssueAttachment[] {
  if (!text.includes("asset:")) return [];
  const seen = new Set<string>();
  const out: IssueAttachment[] = [];
  for (const match of text.matchAll(ASSET_CITATION_RE)) {
    const sha = (match[1] ?? "").toLowerCase();
    const ext = (match[2] ?? "").toLowerCase();
    const key = `${sha}.${ext}`;
    if (!sha || !ext || seen.has(key)) continue;
    seen.add(key);
    out.push({ sha, ext });
  }
  return out;
}

/** Swap `asset:<oldName>` to `asset:<newName>` inside markdown image targets (e.g. after baking boxes). */
export function replaceAssetUri(text: string, oldName: string, newName: string): string {
  const from = oldName.toLowerCase();
  const to = newName.toLowerCase();
  if (from === to) return text;
  return text.replace(new RegExp(`\\(asset:${from.replace(".", "\\.")}\\)`, "gi"), `(asset:${to})`);
}

/**
 * Find an active `![<query>` image citation token ending at cursor `head`.
 * Stops at `]`, `(`, `)`, or newline, and stays silent when editing inside an existing `![alt](...)`.
 */
export function findActiveImageCiteQuery(text: string, head: number): ActiveImageCiteQuery | null {
  const clamped = Math.max(0, Math.min(head, text.length));
  if (/^\s*\]\(/.test(text.slice(clamped))) return null;
  const lineStart = text.lastIndexOf("\n", clamped - 1) + 1;
  const before = text.slice(lineStart, clamped);
  const relIdx = before.lastIndexOf("![");
  if (relIdx < 0) return null;
  const query = before.slice(relIdx + 2);
  if (/[\]()\r\n]/.test(query)) return null;
  return { from: lineStart + relIdx, to: clamped, query };
}

/** Compute the replacement edit when picking an attachment from the `![` popup. */
export function imageCiteReplacement(query: ActiveImageCiteQuery, citation: string): TextEdit {
  return { from: query.from, to: query.to, insert: citation, anchor: query.from + citation.length };
}

/**
 * Compute the document edit when pasting/capturing or clicking a chip to cite an image.
 * In commit mode (`new`/`edit`), if the cursor is on line 1 and line 1 already has title text,
 * inserts the citation in a new paragraph below line 1 so the issue title stays clean.
 */
export function citationInsertEdit(
  doc: string,
  selection: { readonly from: number; readonly to: number },
  citation: string,
  commitMode: boolean,
): TextEdit {
  if (commitMode) {
    const firstNl = doc.indexOf("\n");
    const onLine1 = firstNl === -1 || selection.from <= firstNl;
    const line1 = firstNl === -1 ? doc : doc.slice(0, firstNl);
    if (onLine1 && line1.trim().length > 0) {
      const pos = firstNl === -1 ? doc.length : firstNl;
      const insert = `\n\n${citation}`;
      return { from: pos, to: pos, insert, anchor: pos + insert.length };
    }
  }
  return { from: selection.from, to: selection.to, insert: citation, anchor: selection.from + citation.length };
}

function candidateLabel(caption: string | undefined, fallback: string): string {
  const clean = sanitizeCaption(caption);
  return clean || fallback;
}

function addCandidate(seen: Set<string>, out: AttachmentCandidate[], entry: AttachmentCandidate): void {
  if (seen.has(entry.name)) return;
  seen.add(entry.name);
  out.push(entry);
}

function collectPending(pending: readonly PendingAttachmentRef[], seen: Set<string>, out: AttachmentCandidate[]): void {
  pending.forEach((att, idx) => {
    const sha = att.sha.toLowerCase();
    const ext = att.ext.toLowerCase();
    addCandidate(seen, out, {
      sha,
      ext,
      name: `${sha}.${ext}`,
      caption: att.caption,
      label: candidateLabel(att.caption, `img ${String(idx + 1)}`),
      source: "pending",
      previewUrl: att.previewUrl,
    });
  });
}

function collectIssueAttachments(
  issue: Issue,
  source: "current" | "other",
  seen: Set<string>,
  out: AttachmentCandidate[],
): void {
  const count = issue.attachments.length;
  for (let i = count - 1; i >= 0; i--) {
    const att = issue.attachments[i];
    if (!att) continue;
    const sha = att.sha.toLowerCase();
    const ext = att.ext.toLowerCase();
    const fallback = source === "current" ? `img ${String(i + 1)}` : `${sha.slice(0, 8)}.${ext}`;
    addCandidate(seen, out, {
      sha,
      ext,
      name: `${sha}.${ext}`,
      caption: att.caption,
      label: candidateLabel(att.caption, fallback),
      source,
      issueId: issue.id,
      issueTitle: issue.title,
    });
  }
}

function collectAllCandidates(
  currentIssueId: string | null,
  byId: ReadonlyMap<string, Issue>,
  pending: readonly PendingAttachmentRef[],
): AttachmentCandidate[] {
  const seen = new Set<string>();
  const out: AttachmentCandidate[] = [];
  collectPending(pending, seen, out);
  const current = currentIssueId ? byId.get(currentIssueId) : undefined;
  if (current) collectIssueAttachments(current, "current", seen, out);
  const others = [...byId.values()]
    .filter((issue) => issue.id !== currentIssueId && issue.attachments.length > 0)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  for (const issue of others) collectIssueAttachments(issue, "other", seen, out);
  return out;
}

const TIER_BONUS: Record<AttachmentCandidateSource, number> = { pending: 6, current: 4, other: 0 };

function scoreAttachmentCandidate(candidate: AttachmentCandidate, needle: string): number | null {
  const search = [
    candidate.label,
    candidate.caption,
    candidate.issueId,
    candidate.issueTitle,
    candidate.source === "current" ? "this issue" : candidate.source === "pending" ? "pasted draft" : "",
    candidate.name,
  ]
    .filter(Boolean)
    .join(" ");
  const match = fuzzyMatch(search, needle);
  if (!match) return null;
  const labelMatch = fuzzyMatch(candidate.label, needle);
  const base = labelMatch ? Math.max(match.score, labelMatch.score + 3) : match.score;
  return base + TIER_BONUS[candidate.source];
}

const MAX_CANDIDATES = 12;

/**
 * Build and rank image citation candidates:
 * 1. Pending/just-pasted attachments in this draft
 * 2. Current issue's attachments (newest first, so `"after"` lands at top)
 * 3. Other issues' attachments (most recently updated first), fuzzy matched via `keys/fuzzy.ts`.
 */
export function buildAttachmentCandidates(
  currentIssueId: string | null,
  byId: ReadonlyMap<string, Issue>,
  pending: readonly PendingAttachmentRef[],
  query: string,
): readonly AttachmentCandidate[] {
  const all = collectAllCandidates(currentIssueId, byId, pending);
  const needle = query.trim();
  if (!needle) return all.slice(0, MAX_CANDIDATES);
  const scored: { readonly item: AttachmentCandidate; readonly score: number; readonly order: number }[] = [];
  all.forEach((item, order) => {
    const score = scoreAttachmentCandidate(item, needle);
    if (score !== null) scored.push({ item, score, order });
  });
  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  return scored.slice(0, MAX_CANDIDATES).map((entry) => entry.item);
}

/** Attachments relevant to the prompt's compact chip strip (pending + current issue only). */
export function promptChipAttachments(
  currentIssueId: string | null,
  byId: ReadonlyMap<string, Issue>,
  pending: readonly PendingAttachmentRef[],
): readonly AttachmentCandidate[] {
  const seen = new Set<string>();
  const out: AttachmentCandidate[] = [];
  collectPending(pending, seen, out);
  const current = currentIssueId ? byId.get(currentIssueId) : undefined;
  if (current) collectIssueAttachments(current, "current", seen, out);
  return out;
}

/** CM6 update listener that reports the active `![` image citation query at the primary cursor. */
export function createImageCiteExtension(onQuery: (query: ActiveImageCiteQuery | null) => void): Extension {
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
    onQuery(findActiveImageCiteQuery(update.state.doc.toString(), sel.head));
  });
}
