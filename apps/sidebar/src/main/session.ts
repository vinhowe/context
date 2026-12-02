// Shared main-process window session persistence + unified shutdown flush registry.
// Every companion window (Writing, Agents, PopOuts) registers a SessionStore here so bounds,
// visibility, and focus state flush uniformly on every exit (⌘Q, SIGTERM, or Restart to update)
// instead of each window hand-rolling timers or special-casing restart hooks.
import type { BaseWindow } from "electron";
import { readFileSync } from "node:fs";
import { writeAtomic } from "./files.js";

const DEBOUNCE_MS = 450;

const activeStores = new Set<{ flush: () => void }>();

/** Flush every registered window session synchronously (called on every clean app exit). */
export function flushAllSessions(): void {
  for (const store of activeStores) store.flush();
}

export class SessionStore<T> {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly entry = { flush: () => this.flush() };

  constructor(
    private readonly file: string,
    private readonly label: string,
    private readonly snapshot: () => T,
  ) {
    activeStores.add(this.entry);
  }

  /** Read raw JSON from disk (null when missing or unreadable). */
  readRaw(): unknown {
    try {
      return JSON.parse(readFileSync(this.file, "utf8")) as unknown;
    } catch {
      return null;
    }
  }

  /** Debounced persist for rapid events like move/resize. */
  schedule(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), DEBOUNCE_MS);
  }

  /** Immediate atomic persist (visibility/focus transitions and app shutdown). */
  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    try {
      writeAtomic(this.file, JSON.stringify(this.snapshot()));
    } catch (e) {
      console.warn(`[${this.label}] couldn't save window state`, e);
    }
  }

  /** Attach standard geometry/visibility/focus persistence listeners to a BaseWindow or BrowserWindow. */
  watchWindow(win: BaseWindow): void {
    win.on("show", () => this.flush());
    win.on("hide", () => this.flush());
    win.on("focus", () => this.flush());
    win.on("blur", () => this.flush());
    win.on("moved", () => this.schedule());
    win.on("resized", () => this.schedule());
  }
}
