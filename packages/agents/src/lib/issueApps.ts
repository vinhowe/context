/**
 * Canonical sub-service definitions, `@` mention detection, and active autocomplete query
 * helpers for issue entry and filtering in `@context/agents`.
 */
import type { Issue } from "@context/issues/core";

import { fuzzyMatch } from "@context/ui/keys";

const ISSUE_APP_IDS = ["agents", "sidebar", "canvas", "canvas-ipad", "hub"] as const;
export type IssueAppId = (typeof ISSUE_APP_IDS)[number];

export interface IssueAppSpec {
  readonly id: IssueAppId;
  readonly label: string;
  readonly mention: string;
  readonly aliases: readonly string[];
}

const SPEC_BY_ID: Record<IssueAppId, IssueAppSpec> = {
  agents: { id: "agents", label: "Agents", mention: "@agents", aliases: ["agents"] },
  sidebar: { id: "sidebar", label: "Sidebar", mention: "@sidebar", aliases: ["sidebar", "sidebar-writing"] },
  canvas: { id: "canvas", label: "Canvas", mention: "@canvas", aliases: ["canvas", "canvas-web"] },
  "canvas-ipad": { id: "canvas-ipad", label: "iPad", mention: "@ipad", aliases: ["ipad", "canvas-ipad"] },
  hub: { id: "hub", label: "Hub", mention: "@hub", aliases: ["hub", "context-hub", "note-hub"] },
};

export const ISSUE_APPS: readonly IssueAppSpec[] = ISSUE_APP_IDS.map((id) => SPEC_BY_ID[id]);

const ALIAS_TO_APP = new Map<string, IssueAppId>();
for (const spec of ISSUE_APPS) {
  ALIAS_TO_APP.set(spec.id, spec.id);
  ALIAS_TO_APP.set(spec.mention.slice(1).toLowerCase(), spec.id);
  for (const alias of spec.aliases) ALIAS_TO_APP.set(alias.toLowerCase(), spec.id);
}

/** Look up the canonical spec for a known app id. */
export function issueAppSpec(id: IssueAppId): IssueAppSpec {
  return SPEC_BY_ID[id];
}

/** Normalize a raw app string or tag (with optional leading `@`) to a canonical `IssueAppId`. */
export function normalizeIssueApp(raw?: string | null): IssueAppId | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase().replace(/^@/, "");
  if (!cleaned) return null;
  return ALIAS_TO_APP.get(cleaned) ?? null;
}

/** Resolve an issue's canonical app from `issue.app` first, falling back to matching tags. */
export function issueAppOf(issue: Pick<Issue, "app" | "tags">): IssueAppId | null {
  const fromApp = normalizeIssueApp(issue.app);
  if (fromApp) return fromApp;
  for (const tag of issue.tags) {
    const fromTag = normalizeIssueApp(tag);
    if (fromTag) return fromTag;
  }
  return null;
}

export interface DetectedAppMention {
  readonly app: IssueAppId;
  readonly start: number;
  readonly end: number;
  readonly isLeading: boolean;
}

const MENTION_PATTERN = /(^|\s)(@([a-z0-9-]+))(?=$|[\s:,])/gi;

/**
 * Find the first canonical `@<app>` mention in `text`.
 * Must be preceded by start-of-string or whitespace and followed by whitespace, `:`, `,`, or end,
 * so email addresses like `foo@canvas.com` are never matched.
 */
export function detectAppMention(text: string): DetectedAppMention | null {
  for (const match of text.matchAll(MENTION_PATTERN)) {
    const lead = match[1] ?? "";
    const token = match[2] ?? "";
    const name = match[3] ?? "";
    const app = normalizeIssueApp(name);
    if (!app) continue;
    const start = match.index + lead.length;
    const end = start + token.length;
    const isLeading = /^[ \t]*$/.test(text.slice(0, start));
    return { app, start, end, isLeading };
  }
  return null;
}

/**
 * Extract an app mention from a title line. If the mention is at the start (`@canvas Fix` or
 * `@canvas: Fix`), strips the leading prefix token cleanly; mid-sentence mentions (`Sync @canvas`)
 * preserve the sentence intact while still extracting `app`.
 */
export function stripLeadingAppPrefix(title: string): { readonly app: IssueAppId | null; readonly title: string } {
  const trimmed = title.trim();
  const mention = detectAppMention(trimmed);
  if (!mention) return { app: null, title: trimmed };
  if (!mention.isLeading) return { app: mention.app, title: trimmed };
  const stripped = trimmed
    .slice(mention.end)
    .replace(/^[:,\s]+/, "")
    .trim();
  return { app: mention.app, title: stripped };
}

export interface ActiveAtQuery {
  readonly from: number;
  readonly to: number;
  readonly query: string;
}

const ACTIVE_AT_PATTERN = /(^|\s)@([a-z0-9-]*)$/i;
const WORD_CHAR_AFTER = /[a-z0-9-.]/i;

/**
 * Find an active `@<query>` token ending at cursor position `head` for live autocomplete.
 * Triggers on `@` at line start or after whitespace when not inside an existing word/domain.
 */
export function findActiveAtQuery(text: string, head: number): ActiveAtQuery | null {
  const clamped = Math.max(0, Math.min(head, text.length));
  const nextChar = text.charAt(clamped);
  if (nextChar && WORD_CHAR_AFTER.test(nextChar)) return null;
  const lineStart = text.lastIndexOf("\n", clamped - 1) + 1;
  const before = text.slice(lineStart, clamped);
  const match = ACTIVE_AT_PATTERN.exec(before);
  if (!match) return null;
  const lead = match[1] ?? "";
  const query = match[2] ?? "";
  const from = lineStart + match.index + lead.length;
  return { from, to: clamped, query };
}

function scoreCandidate(spec: IssueAppSpec, needle: string): number | null {
  const fields = [spec.mention.slice(1), spec.label, spec.id, ...spec.aliases];
  let best: number | null = null;
  for (const field of fields) {
    const lower = field.toLowerCase();
    if (lower === needle) return 1000;
    if (lower.startsWith(needle)) {
      const score = 500 - field.length;
      if (best === null || score > best) best = score;
      continue;
    }
    const fuzzy = fuzzyMatch(field, needle);
    if (fuzzy && (best === null || fuzzy.score > best)) best = fuzzy.score;
  }
  return best;
}

/** Prefix + fuzzy filter canonical sub-services for the `@` autocomplete popup. */
export function filterAppCandidates(query: string): readonly IssueAppSpec[] {
  const needle = query.trim().toLowerCase().replace(/^@/, "");
  if (!needle) return ISSUE_APPS;
  const scored: { readonly spec: IssueAppSpec; readonly score: number; readonly order: number }[] = [];
  ISSUE_APPS.forEach((spec, order) => {
    const score = scoreCandidate(spec, needle);
    if (score !== null) scored.push({ spec, score, order });
  });
  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  return scored.map((entry) => entry.spec);
}

/** Count issues per canonical sub-service for a given list of issues. */
export function countIssuesByApp(issues: readonly Pick<Issue, "app" | "tags">[]): Record<IssueAppId, number> {
  const counts: Record<IssueAppId, number> = {
    agents: 0,
    sidebar: 0,
    canvas: 0,
    "canvas-ipad": 0,
    hub: 0,
  };
  for (const issue of issues) {
    const app = issueAppOf(issue);
    if (app) counts[app] += 1;
  }
  return counts;
}

const APP_FILTER_STOPS: readonly (IssueAppId | null)[] = [null, ...ISSUE_APP_IDS];

/** Step backward or forward through the App filter bar (`All` -> canonical apps -> wrap). */
export function stepIssueApp(current: IssueAppId | null, delta: number): IssueAppId | null {
  const idx = APP_FILTER_STOPS.indexOf(current);
  const start = idx < 0 ? 0 : idx;
  const len = APP_FILTER_STOPS.length;
  return APP_FILTER_STOPS[(((start + delta) % len) + len) % len] ?? null;
}
