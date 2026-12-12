import { join } from "node:path";
import { readJson, writeJson } from "../files.js";

const SESSION_FILE = "browser-tabs.json";
const MAX_CLOSED = 25;
const EMPTY_SESSION: SavedBrowserSession = { tabs: [], activeIndex: -1 };

export interface SavedTabRecord {
  readonly uid?: string;
  readonly url: string;
  readonly title: string;
  readonly favicon: string;
  readonly pinnedUrl?: string;
  readonly partition?: string;
}

export interface SavedBrowserSession {
  readonly tabs: readonly SavedTabRecord[];
  readonly activeIndex: number;
}

function isSavedTab(value: unknown): value is SavedTabRecord {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  const validPin = r.pinnedUrl === undefined || (typeof r.pinnedUrl === "string" && r.pinnedUrl.length > 0);
  const validPartition = r.partition === undefined || (typeof r.partition === "string" && r.partition.length > 0);
  return (
    typeof r.url === "string" &&
    r.url.length > 0 &&
    typeof r.title === "string" &&
    typeof r.favicon === "string" &&
    validPin &&
    validPartition
  );
}

export function loadSavedSession(userDataDir: string): SavedBrowserSession {
  return readJson(join(userDataDir, SESSION_FILE), EMPTY_SESSION, (raw) => {
    const parsed = (typeof raw === "object" && raw !== null ? raw : {}) as { tabs?: unknown; activeIndex?: unknown };
    const tabs = Array.isArray(parsed.tabs) ? parsed.tabs.filter(isSavedTab) : [];
    const rawIdx = typeof parsed.activeIndex === "number" ? parsed.activeIndex : 0;
    const activeIndex = tabs.length === 0 ? -1 : Math.max(0, Math.min(rawIdx, tabs.length - 1));
    return { tabs, activeIndex };
  });
}

export function saveBrowserSession(userDataDir: string, session: SavedBrowserSession): void {
  writeJson(join(userDataDir, SESSION_FILE), session, { pretty: true });
}

/** Tracks debounced tab persistence and a bounded recently-closed stack for Cmd+Shift+T. */
export class BrowserSessionStore {
  private readonly closed: SavedTabRecord[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private latest: SavedBrowserSession = EMPTY_SESSION;

  constructor(private readonly userDataDir: string) {}

  get canReopenClosed(): boolean {
    return this.closed.length > 0;
  }

  load(): SavedBrowserSession {
    return loadSavedSession(this.userDataDir);
  }

  recordClosed(tab: SavedTabRecord): void {
    if (!tab.url || tab.url === "about:blank") return;
    this.closed.push(tab);
    if (this.closed.length > MAX_CLOSED) this.closed.shift();
  }

  popClosed(): SavedTabRecord | null {
    return this.closed.pop() ?? null;
  }

  scheduleSave(session: SavedBrowserSession): void {
    this.latest = session;
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      saveBrowserSession(this.userDataDir, this.latest);
    }, 350);
    this.timer.unref();
  }

  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    saveBrowserSession(this.userDataDir, this.latest);
  }
}
