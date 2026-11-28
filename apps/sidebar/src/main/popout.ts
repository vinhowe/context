// Windows of their own (⌃w T, :window): the outline in a plain, resizable window beside the
// sidebar, the same page at #window/<thread> (empty: glance), on the same store (each window its
// own session of it). The sidebar stays as it is; a window is moved and closed as any window is.
// Requests about the sidebar's own window (the keyboard, its width, its layout) are the sidebar's
// alone (ipc.ts).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow, ipcMain, type Rectangle } from "electron";
import { writeAtomic } from "./files.js";
import { pageUrl } from "./pages.js";

const WIDTH = 720;
const HEIGHT = 820;
/** Each new one this far down and right of the last, so they don't sit exactly on top. */
const STEP = 24;
const KEEP_MS = 400;

interface KeptPopOut {
  thread: string;
  bounds?: Rectangle;
}

/** Windows of their own, the same page as the sidebar's (main's build, in `here`): each its own
 *  session of the one store (docs/livestore.md). */
export function startPopOuts(here: string, dir: string): PopOuts {
  return new PopOuts({ preload: join(here, "../preload/index.mjs"), page: pageUrl(), dir });
}

interface PopOutOptions {
  preload: string;
  page: string;
  dir: string;
}

export class PopOuts {
  private readonly wins = new Map<BrowserWindow, string>();
  private readonly file: string;
  private quitting = false;
  private keepTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly o: PopOutOptions) {
    this.file = join(o.dir, "popouts.json");
    app.on("before-quit", () => {
      this.quitting = true;
    });
    ipcMain.on("win:pop-out", (_e, thread: unknown) => {
      this.open(typeof thread === "string" ? thread : "");
    });
  }

  /** Reopen pop-out thread windows that were open before restart. */
  restore(): void {
    let kept: KeptPopOut[];
    try {
      const parsed = JSON.parse(readFileSync(this.file, "utf8")) as unknown;
      kept = Array.isArray(parsed)
        ? parsed.filter((item): item is KeptPopOut => typeof item === "object" && item !== null && "thread" in item)
        : [];
    } catch {
      return;
    }
    for (const item of kept) this.open(item.thread, item.bounds, true);
  }

  /** Flush current pop-out window positions before an explicit restart. */
  flush(): void {
    clearTimeout(this.keepTimer);
    this.saveNow();
  }

  /** A new window at `thread` ("": glance), up and with the keyboard (or inactive when restoring). */
  open(thread: string, bounds?: Rectangle, inactive = false): void {
    const n = this.wins.size;
    const win = new BrowserWindow({
      ...(bounds ?? { width: WIDTH, height: HEIGHT, ...this.placed(n) }),
      minWidth: 320,
      minHeight: 240,
      title: "Threads",
      show: false,
      webPreferences: { preload: this.o.preload, sandbox: false },
    });
    // As the sidebar: out of screen captures until its page says it isn't in a private thread.
    win.setContentProtection(true);
    win.webContents.on("will-navigate", (e) => {
      e.preventDefault(); // links open in the browser, not here
    });
    this.wins.set(win, thread);
    win.on("closed", () => {
      this.wins.delete(win);
      if (!this.quitting) this.saveNow();
    });
    win.on("moved", () => this.keepSoon());
    win.on("resized", () => this.keepSoon());
    win.once("ready-to-show", () => {
      if (inactive) {
        win.showInactive();
      } else {
        win.show();
        win.focus();
      }
      this.saveNow();
    });
    const hash = `window/${thread}`;
    void win.loadURL(`${this.o.page}#${hash}`);
  }

  private saveNow(): void {
    const entries: KeptPopOut[] = [];
    for (const [win, thread] of this.wins) {
      if (!win.isDestroyed()) entries.push({ thread, bounds: win.getBounds() });
    }
    try {
      writeAtomic(this.file, JSON.stringify(entries));
    } catch {
      // Non-fatal.
    }
  }

  private keepSoon(): void {
    clearTimeout(this.keepTimer);
    this.keepTimer = setTimeout(() => this.saveNow(), KEEP_MS);
  }

  /** Below and right of the newest one, if there's one. */
  private placed(n: number): { x?: number; y?: number } {
    const last = [...this.wins.keys()].at(-1);
    if (!n || !last || last.isDestroyed()) return {};
    const [x = 0, y = 0] = last.getPosition();
    return { x: x + STEP, y: y + STEP };
  }
}
