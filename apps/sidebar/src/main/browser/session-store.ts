import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SESSION_FILE = "browser-tabs.json";
const MAX_CLOSED = 25;

export interface SavedTabRecord {
  readonly url: string;
  readonly title: string;
  readonly favicon: string;
}

export interface SavedBrowserSession {
  readonly tabs: readonly SavedTabRecord[];
  readonly activeIndex: number;
}

function isSavedTab(value: unknown): value is SavedTabRecord {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  return typeof r.url === "string" && r.url.length > 0 && typeof r.title === "string" && typeof r.favicon === "string";
}

export function loadSavedSession(userDataDir: string): SavedBrowserSession {
  const path = join(userDataDir, SESSION_FILE);
  if (!existsSync(path)) return { tabs: [], activeIndex: -1 };
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { tabs?: unknown; activeIndex?: unknown };
    const tabs = Array.isArray(parsed.tabs) ? parsed.tabs.filter(isSavedTab) : [];
    const rawIdx = typeof parsed.activeIndex === "number" ? parsed.activeIndex : 0;
    const activeIndex = tabs.length === 0 ? -1 : Math.max(0, Math.min(rawIdx, tabs.length - 1));
    return { tabs, activeIndex };
  } catch {
    return { tabs: [], activeIndex: -1 };
  }
}

export function saveBrowserSession(userDataDir: string, session: SavedBrowserSession): void {
  try {
    mkdirSync(userDataDir, { recursive: true });
    writeFileSync(join(userDataDir, SESSION_FILE), JSON.stringify(session, null, 2) + "\n", "utf8");
  } catch {
    /* ignore transient write errors */
  }
}

/** Tracks debounced tab persistence and a bounded recently-closed stack for Cmd+Shift+T. */
export class BrowserSessionStore {
  private readonly closed: SavedTabRecord[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private latest: SavedBrowserSession = { tabs: [], activeIndex: -1 };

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
