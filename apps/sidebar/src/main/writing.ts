// Writing windows: an entry in a window of its own, to write at length (the renderer's writing
// page, lib/writing/). They're ordinary windows, as Obsidian's are: our own frame, in the Dock
// while any is open (the app is otherwise an accessory, with no Dock icon), and they stay: a
// restart brings back the ones that were open, where they were. ⌘W (or the window's close button)
// closes one: the page saves first (and an entry it was opened empty for, still empty, goes). One
// window per entry; opening it again brings it up. Each gets the log's events as the sidebar does;
// the sidebar is told which entries are open, so their rows say so. Never in a screenshot.
import { app, BrowserWindow, ipcMain, type Rectangle } from "electron";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Pushes } from "$shared/ipc";
import { writeAtomic } from "./files.js";

const WIDTH = 680;
const HEIGHT = 780;
/** Moves and resizes are kept after this pause (ms). */
const KEEP_MS = 500;

/** An open window, as kept for next time. */
interface Kept {
  entry: string;
  bounds?: Rectangle;
}

function isKept(v: unknown): v is Kept {
  return typeof v === "object" && v !== null && typeof (v as Kept).entry === "string";
}

export class WritingWindows {
  private readonly open = new Map<string, BrowserWindow>();
  /** Windows the page has saved and said may close. */
  private readonly closable = new Set<BrowserWindow>();
  private quitting = false;
  private keepTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly file: string;

  constructor(
    private readonly o: {
      preload: string;
      page: { url: string } | { file: string };
      dir: string;
      /** Which entries are open in a window now (for the sidebar). */
      changed: (entries: string[]) => void;
    },
  ) {
    this.file = join(o.dir, "writing.json");
    app.on("before-quit", () => {
      this.quitting = true;
    });
    ipcMain.on("write:open", (_e, entry: unknown) => {
      if (typeof entry === "string" && entry) this.show(entry);
    });
    // The page saved: now it may close.
    ipcMain.on("write:closable", (e) => {
      const win = BrowserWindow.fromWebContents(e.sender);
      if (!win) return;
      this.closable.add(win);
      win.close();
    });
  }

  /** The windows that were open last time, where they were. */
  restore(): void {
    let kept: unknown;
    try {
      kept = JSON.parse(readFileSync(this.file, "utf8"));
    } catch {
      return;
    }
    if (Array.isArray(kept)) for (const k of kept.filter(isKept)) this.show(k.entry, k.bounds, false);
  }

  /** The entry's window, made if it isn't open, and brought to the front (`focus`). */
  show(entry: string, bounds?: Rectangle, focus = true): void {
    const had = this.open.get(entry);
    if (had && !had.isDestroyed()) {
      had.show();
      had.focus();
      return;
    }
    const win = this.make(bounds);
    win.once("ready-to-show", () => {
      if (focus) win.show();
      else win.showInactive();
    });
    this.watch(win, entry);
    const hash = `write=${encodeURIComponent(entry)}`;
    if ("url" in this.o.page) void win.loadURL(`${this.o.page.url}#${hash}`);
    else void win.loadFile(this.o.page.file, { hash });
    this.open.set(entry, win);
    this.opened();
  }

  private make(bounds?: Rectangle): BrowserWindow {
    const win = new BrowserWindow({
      ...(bounds ?? { width: WIDTH, height: HEIGHT }),
      minWidth: 360,
      minHeight: 240,
      title: "Writing",
      show: false,
      // Our own frame, as Obsidian has: no title bar, the window's buttons inset in the page's
      // header (which is where it's dragged from).
      titleBarStyle: "hiddenInset",
      trafficLightPosition: { x: 12, y: 13 },
      webPreferences: { preload: this.o.preload, sandbox: false },
    });
    win.setContentProtection(true); // never in a screenshot, nor shared
    // Links open in the browser, not here.
    win.webContents.on("will-navigate", (e) => {
      e.preventDefault();
    });
    return win;
  }

  private watch(win: BrowserWindow, entry: string): void {
    // ⌘W or the close button: the page saves first, then says it may close (write:closable). As
    // the app quits, it just goes (and comes back next time).
    win.on("close", (e) => {
      if (this.quitting || this.closable.has(win)) return;
      e.preventDefault();
      win.webContents.send("write:close", null);
    });
    win.on("closed", () => {
      this.closable.delete(win);
      if (this.open.get(entry) === win) this.open.delete(entry);
      if (!this.quitting) this.opened();
    });
    win.on("moved", () => {
      this.keepSoon();
    });
    win.on("resized", () => {
      this.keepSoon();
    });
  }

  /** The set of open windows changed: the Dock, the sidebar, and next time's list. */
  private opened(): void {
    if (process.platform === "darwin") app.setActivationPolicy(this.open.size ? "regular" : "accessory");
    this.o.changed([...this.open.keys()]);
    this.keepSoon();
  }

  private keepSoon(): void {
    clearTimeout(this.keepTimer);
    this.keepTimer = setTimeout(() => {
      const kept: Kept[] = [...this.open].map(([entry, w]) => ({
        entry,
        ...(w.isDestroyed() ? {} : { bounds: w.getBounds() }),
      }));
      try {
        writeAtomic(this.file, JSON.stringify(kept));
      } catch (e) {
        console.warn("[writing] couldn't keep the open windows", e);
      }
    }, KEEP_MS);
  }

  /** What every window hears (the log's events, as the sidebar does). */
  push<K extends keyof Pushes>(channel: K, payload: Pushes[K]): void {
    for (const w of this.open.values()) if (!w.isDestroyed()) w.webContents.send(channel, payload);
  }
}
