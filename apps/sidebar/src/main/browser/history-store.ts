// Persisted browser history store: records visited web URLs and merges Chrome history imports.
import { join } from "node:path";
import type { BrowserHistoryEntry } from "../../shared/chrome-import.js";
import { DebouncedJsonStore } from "../files.js";

const HISTORY_FILE = "browser-history.json";
const MAX_ENTRIES = 4000;
const SAVE_DEBOUNCE_MS = 1000;

function isHistoryEntry(value: unknown): value is BrowserHistoryEntry {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.url === "string" &&
    r.url.length > 0 &&
    typeof r.title === "string" &&
    typeof r.visitCount === "number" &&
    Number.isFinite(r.visitCount) &&
    typeof r.lastVisitedAt === "number" &&
    Number.isFinite(r.lastVisitedAt)
  );
}

function isTrackableUrl(rawUrl: string): boolean {
  return rawUrl.startsWith("https://") || rawUrl.startsWith("http://");
}

function parseHistoryEntries(raw: unknown): BrowserHistoryEntry[] {
  if (typeof raw !== "object" || raw === null) return [];
  const list = (raw as { entries?: unknown }).entries;
  return Array.isArray(list)
    ? list.filter((item): item is BrowserHistoryEntry => isHistoryEntry(item) && isTrackableUrl(item.url))
    : [];
}

export class BrowserHistoryStore {
  private readonly entries = new Map<string, BrowserHistoryEntry>();
  private readonly store: DebouncedJsonStore<BrowserHistoryEntry[]>;

  constructor(userDataDir: string) {
    this.store = new DebouncedJsonStore(join(userDataDir, HISTORY_FILE), {
      fallback: [],
      parse: parseHistoryEntries,
      serialize: () => ({ entries: [...this.entries.values()].sort((a, b) => b.lastVisitedAt - a.lastVisitedAt) }),
      debounceMs: SAVE_DEBOUNCE_MS,
    });
    for (const item of this.store.load()) this.entries.set(item.url, item);
  }

  get size(): number {
    return this.entries.size;
  }

  recordVisit(url: string, title: string, now = Date.now()): void {
    if (!isTrackableUrl(url)) return;
    const prev = this.entries.get(url);
    const trimmed = title.trim();
    this.entries.set(url, {
      url,
      title: trimmed.length > 0 ? trimmed : (prev?.title ?? url),
      visitCount: (prev?.visitCount ?? 0) + 1,
      lastVisitedAt: Math.max(prev?.lastVisitedAt ?? 0, now),
    });
    this.prune();
    this.store.schedule();
  }

  updateTitle(url: string, title: string): void {
    const clean = title.trim();
    if (!clean) return;
    const prev = this.entries.get(url);
    if (!prev || prev.title === clean) return;
    this.entries.set(url, { ...prev, title: clean });
    this.store.schedule();
  }

  mergeEntries(incoming: readonly BrowserHistoryEntry[]): number {
    let addedOrUpdated = 0;
    for (const item of incoming) {
      if (this.mergeOneEntry(item)) addedOrUpdated += 1;
    }
    if (addedOrUpdated > 0) {
      this.prune();
      this.store.flush();
    }
    return addedOrUpdated;
  }

  private mergeOneEntry(item: BrowserHistoryEntry): boolean {
    if (!isTrackableUrl(item.url)) return false;
    const prev = this.entries.get(item.url);
    const title = item.title.trim();
    const visitCount = Math.max(1, Math.round(item.visitCount));
    if (!prev) {
      this.entries.set(item.url, {
        url: item.url,
        title: title || item.url,
        visitCount,
        lastVisitedAt: item.lastVisitedAt,
      });
      return true;
    }
    const nextVisited = Math.max(prev.lastVisitedAt, item.lastVisitedAt);
    const nextCount = Math.max(prev.visitCount, visitCount);
    const nextTitle = nextVisited > prev.lastVisitedAt && title ? title : prev.title;
    if (nextVisited === prev.lastVisitedAt && nextCount === prev.visitCount && nextTitle === prev.title) return false;
    this.entries.set(item.url, { url: item.url, title: nextTitle, visitCount: nextCount, lastVisitedAt: nextVisited });
    return true;
  }

  search(query: string, limit = 8): BrowserHistoryEntry[] {
    const tokens = query
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length > 0);
    if (tokens.length === 0) return [];
    const matches: BrowserHistoryEntry[] = [];
    for (const entry of this.entries.values()) {
      const hay = `${entry.title} ${entry.url}`.toLowerCase();
      if (tokens.every((t) => hay.includes(t))) matches.push(entry);
    }
    matches.sort((a, b) => b.lastVisitedAt - a.lastVisitedAt || b.visitCount - a.visitCount);
    return matches.slice(0, Math.max(1, limit));
  }

  list(query = "", limit = 200): BrowserHistoryEntry[] {
    if (query.trim()) return this.search(query, limit);
    return [...this.entries.values()]
      .sort((a, b) => b.lastVisitedAt - a.lastVisitedAt || b.visitCount - a.visitCount)
      .slice(0, Math.max(1, limit));
  }

  deleteEntry(url: string): void {
    if (this.entries.delete(url)) this.store.flush();
  }

  clearSince(sinceMs: number): void {
    if (sinceMs <= 0) {
      if (this.entries.size === 0) return;
      this.entries.clear();
      this.store.flush();
      return;
    }
    let removed = false;
    for (const [url, entry] of this.entries.entries()) {
      if (entry.lastVisitedAt >= sinceMs) {
        this.entries.delete(url);
        removed = true;
      }
    }
    if (removed) this.store.flush();
  }

  flush(): void {
    this.store.flush();
  }

  private prune(): void {
    if (this.entries.size <= MAX_ENTRIES) return;
    const sorted = [...this.entries.values()].sort((a, b) => b.lastVisitedAt - a.lastVisitedAt);
    this.entries.clear();
    for (const entry of sorted.slice(0, MAX_ENTRIES)) this.entries.set(entry.url, entry);
  }
}
