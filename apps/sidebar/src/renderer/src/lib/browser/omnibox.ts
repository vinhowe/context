// Pure omnibox ranking, inline suffix autofill, and match highlighting for the browser address bar.
import type { BrowserTabSummary } from "$shared/browser-ipc";
import type { BrowserHistoryEntry } from "$shared/chrome-import";

export type OmniboxItem =
  | { readonly kind: "go"; readonly id: string; readonly url: string; readonly displayUrl: string }
  | { readonly kind: "search"; readonly id: string; readonly query: string }
  | {
      readonly kind: "tab";
      readonly id: string;
      readonly tabUid: string;
      readonly title: string;
      readonly url: string;
      readonly displayUrl: string;
      readonly pinned: boolean;
      readonly score: number;
    }
  | {
      readonly kind: "history";
      readonly id: string;
      readonly title: string;
      readonly url: string;
      readonly displayUrl: string;
      readonly visitCount: number;
      readonly lastVisitedAt: number;
      readonly score: number;
    };

export interface InlineCompletion {
  readonly fullText: string;
  readonly url: string;
}

export interface HighlightSegment {
  readonly text: string;
  readonly match: boolean;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const URL_LIKE_RE =
  /^(?:[a-z][a-z0-9+.-]*:\/\/\S+|localhost(?::\d+)?(?:\/\S*)?|\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?(?:\/\S*)?|[^\s/]+\.[a-z]{2,}(?::\d+)?(?:\/\S*)?)$/i;

export function looksLikeUrl(raw: string): boolean {
  const s = raw.trim();
  return s.length > 0 && !/\s/.test(s) && URL_LIKE_RE.test(s);
}

function normalizeUrlCandidate(raw: string): string {
  const s = raw.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return s;
  if (/^(?:localhost|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?:\/|$)/i.test(s)) return `http://${s}`;
  return `https://${s}`;
}

export function cleanDisplayUrl(rawUrl: string): string {
  const stripped = rawUrl.replace(/^https?:\/\/(?:www\.)?/i, "");
  return stripped.endsWith("/") && stripped.indexOf("/") === stripped.length - 1 ? stripped.slice(0, -1) : stripped;
}

function recencyWeight(lastVisitedAt: number, nowMs: number): number {
  const age = Math.max(0, nowMs - lastVisitedAt);
  if (age < 4 * HOUR_MS) return 100;
  if (age < DAY_MS) return 75;
  if (age < 7 * DAY_MS) return 50;
  if (age < 30 * DAY_MS) return 30;
  return 15;
}

function matchBonus(hayUrl: string, hayTitle: string, tokens: readonly string[], rawLower: string): number {
  let bonus = 0;
  const host = hayUrl.split("/")[0] ?? "";
  if (host.startsWith(rawLower)) bonus += 180;
  else if (hayUrl.startsWith(rawLower)) bonus += 140;
  else if (hayTitle.startsWith(rawLower)) bonus += 95;
  for (const t of tokens) {
    if (host.includes(t)) bonus += 35;
    else if (hayTitle.includes(t)) bonus += 25;
    else if (hayUrl.includes(t)) bonus += 15;
  }
  return bonus;
}

function scoreEntry(
  entry: { readonly url: string; readonly title: string; readonly visitCount: number; readonly lastVisitedAt: number },
  tokens: readonly string[],
  rawLower: string,
  nowMs: number,
): number {
  const hayUrl = cleanDisplayUrl(entry.url).toLowerCase();
  const hayTitle = entry.title.toLowerCase();
  const base = recencyWeight(entry.lastVisitedAt, nowMs) + Math.log2(Math.max(1, entry.visitCount) + 1) * 20;
  return tokens.length === 0 ? base : base + matchBonus(hayUrl, hayTitle, tokens, rawLower);
}

function matchesAllTokens(url: string, title: string, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true;
  const hay = `${title} ${url}`.toLowerCase();
  return tokens.every((t) => hay.includes(t));
}

function rankTabs(
  tabs: readonly BrowserTabSummary[],
  activeTabUid: string | null,
  tokens: readonly string[],
  rawLower: string,
): Extract<OmniboxItem, { kind: "tab" }>[] {
  const out: Extract<OmniboxItem, { kind: "tab" }>[] = [];
  for (const tab of tabs) {
    if (tab.uid === activeTabUid || !tab.url || tab.url === "about:blank") continue;
    if (!matchesAllTokens(tab.url, tab.title, tokens)) continue;
    const hayUrl = cleanDisplayUrl(tab.url).toLowerCase();
    const hayTitle = tab.title.toLowerCase();
    const score = (tab.pinned ? 210 : 165) + (tokens.length > 0 ? matchBonus(hayUrl, hayTitle, tokens, rawLower) : 0);
    out.push({
      kind: "tab",
      id: `tab:${tab.uid}`,
      tabUid: tab.uid,
      title: tab.title || cleanDisplayUrl(tab.url),
      url: tab.url,
      displayUrl: cleanDisplayUrl(tab.url),
      pinned: tab.pinned,
      score,
    });
  }
  return out.sort((a, b) => b.score - a.score);
}

function rankHistory(
  history: readonly BrowserHistoryEntry[],
  seenUrls: Set<string>,
  ctx: { readonly tokens: readonly string[]; readonly rawLower: string; readonly nowMs: number },
): Extract<OmniboxItem, { kind: "history" }>[] {
  const out: Extract<OmniboxItem, { kind: "history" }>[] = [];
  for (const h of history) {
    if (seenUrls.has(h.url) || !matchesAllTokens(h.url, h.title, ctx.tokens)) continue;
    seenUrls.add(h.url);
    out.push({
      kind: "history",
      id: `hist:${h.url}`,
      title: h.title || cleanDisplayUrl(h.url),
      url: h.url,
      displayUrl: cleanDisplayUrl(h.url),
      visitCount: h.visitCount,
      lastVisitedAt: h.lastVisitedAt,
      score: scoreEntry(h, ctx.tokens, ctx.rawLower, ctx.nowMs),
    });
  }
  return out.sort((a, b) => b.score - a.score);
}

export function buildOmniboxItems(opts: {
  readonly query: string;
  readonly tabs: readonly BrowserTabSummary[];
  readonly activeTabUid: string | null;
  readonly history: readonly BrowserHistoryEntry[];
  readonly searchSuggestions: readonly string[];
  readonly nowMs?: number;
}): OmniboxItem[] {
  const trimmed = opts.query.trim();
  const rawLower = trimmed.toLowerCase();
  const tokens = rawLower.split(/\s+/).filter((t) => t.length > 0);
  const nowMs = opts.nowMs ?? Date.now();
  const tabMatches = rankTabs(opts.tabs, opts.activeTabUid, tokens, rawLower);
  const seenUrls = new Set(tabMatches.map((t) => t.url));
  const historyMatches = rankHistory(opts.history, seenUrls, { tokens, rawLower, nowMs });

  const items: OmniboxItem[] = [];
  if (trimmed.length > 0) {
    if (looksLikeUrl(trimmed)) {
      const url = normalizeUrlCandidate(trimmed);
      items.push({ kind: "go", id: `go:${url}`, url, displayUrl: cleanDisplayUrl(url) });
    } else {
      items.push({ kind: "search", id: `search:${trimmed}`, query: trimmed });
    }
  }
  const combined = [...tabMatches, ...historyMatches].sort((a, b) => b.score - a.score);
  items.push(...combined.slice(0, trimmed ? 6 : 8));

  const seenQueries = new Set([rawLower]);
  for (const s of opts.searchSuggestions) {
    const key = s.trim().toLowerCase();
    if (!key || seenQueries.has(key) || looksLikeUrl(s)) continue;
    seenQueries.add(key);
    items.push({ kind: "search", id: `suggest:${key}`, query: s.trim() });
    if (items.length >= 10) break;
  }
  return items.slice(0, 10);
}

function matchItemCompletion(
  item: Extract<OmniboxItem, { kind: "tab" | "history" }>,
  typed: string,
  lower: string,
  hasSlash: boolean,
): InlineCompletion | null {
  const clean = item.displayUrl;
  const host = clean.split("/")[0] ?? "";
  if (!hasSlash && host.toLowerCase().startsWith(lower) && host.length > typed.length) {
    return { fullText: `${typed}${host.slice(typed.length)}`, url: `https://${host}/` };
  }
  if (clean.toLowerCase().startsWith(lower) && clean.length > typed.length) {
    return { fullText: `${typed}${clean.slice(typed.length)}`, url: item.url };
  }
  return null;
}

/** Find the best inline suffix completion (e.g. typing `git` -> `github.com`). */
export function computeInlineCompletion(typed: string, items: readonly OmniboxItem[]): InlineCompletion | null {
  if (typed.length < 2 || /\s/.test(typed)) return null;
  const lower = typed.toLowerCase();
  const hasSlash = lower.includes("/");
  for (const item of items) {
    if (item.kind !== "tab" && item.kind !== "history") continue;
    const found = matchItemCompletion(item, typed, lower, hasSlash);
    if (found) return found;
  }
  return null;
}

/** Split text into highlighted substring segments matching the first token match. */
export function highlightText(text: string, query: string): HighlightSegment[] {
  const token = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .find((t) => t.length > 0);
  if (!token) return [{ text, match: false }];
  const idx = text.toLowerCase().indexOf(token);
  if (idx < 0) return [{ text, match: false }];
  const parts: HighlightSegment[] = [];
  if (idx > 0) parts.push({ text: text.slice(0, idx), match: false });
  parts.push({ text: text.slice(idx, idx + token.length), match: true });
  if (idx + token.length < text.length) parts.push({ text: text.slice(idx + token.length), match: false });
  return parts;
}
