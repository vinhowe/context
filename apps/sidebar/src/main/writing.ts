// The writing window: entries to write at length, each in a tab down its side, as Obsidian's
// tabs are (the renderer's writing page, lib/writing/). One window, our own frame, in the Dock
// while it's up (the app is otherwise an accessory, with no Dock icon). `gw` (or :notes) opens an
// entry in a tab of it, or brings that tab up. ⌃⇥ and ⌃⇧⇥ step through the tabs, ⌘1–⌘8 go to one
// (⌘9 the last), ⌘W closes one (the page saves it first, and an entry it was opened empty for,
// still empty, goes), ⌘⇧T opens the last closed again. Closing the window puts it away with its
// tabs; they're there when it comes back, after a restart too, where it was. The sidebar is told
// which entries are open, so their rows say so. Never in a screenshot.
import { app, BrowserWindow, ipcMain, type Input, type Rectangle } from "electron";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Pushes, WriteTabTo } from "$shared/ipc";
import { writeAtomic } from "./files.js";
import { usedMain } from "./usage.js";

const WIDTH = 900;
const HEIGHT = 780;
/** Moves and resizes are kept after this pause (ms). */
const KEEP_MS = 500;

/** The window as kept for next time: its tabs, the one in front, where it was, and if it was up. */
interface Kept {
  tabs: string[];
  active: string | null;
  bounds?: Rectangle;
  shown: boolean;
}

/** A window kept from before tabs: its entry, and where it was. */
const isWindowKept = (k: unknown): k is { entry: string; bounds?: Rectangle } =>
  typeof k === "object" && k !== null && typeof (k as { entry?: unknown }).entry === "string";

/** What was kept: this, or (from before tabs) a list of windows, each its entry, as tabs. */
function keptOf(v: unknown): Kept | null {
  if (Array.isArray(v)) {
    const was = v.filter(isWindowKept);
    return { tabs: was.map((k) => k.entry), active: was[0]?.entry ?? null, bounds: was[0]?.bounds, shown: true };
  }
  if (typeof v !== "object" || v === null || !Array.isArray((v as Kept).tabs)) return null;
  const k = v as Kept;
  return { ...k, tabs: k.tabs.filter((t) => typeof t === "string") };
}

type TabKey = WriteTabTo | "close" | "reopen";

/** ⌘ with a key: ⌘W, ⌘⇧T, ⌘1–⌘9. */
function commandKey(input: Input): TabKey | null {
  const key = input.key.toLowerCase();
  if (key === "w" && !input.shift) return "close";
  if (key === "t" && input.shift) return "reopen";
  const n = /^Digit([1-9])$/.exec(input.code)?.[1];
  return n ? { index: n === "9" ? -1 : Number(n) - 1 } : null;
}

/** A key the window takes for its tabs, before the page sees it. */
function tabKey(input: Input): TabKey | null {
  if (input.type !== "keyDown") return null;
  if (input.control && input.key === "Tab") return { step: input.shift ? -1 : 1 };
  return input.meta && !input.control && !input.alt ? commandKey(input) : null;
}

export class WritingWindows {
  private win: BrowserWindow | null = null;
  private tabs: string[] = [];
  private active: string | null = null;
  /** Tabs closed, the latest last (⌘⇧T opens them again). */
  private readonly closed: string[] = [];
  private bounds: Rectangle | undefined;
  private quitting = false;
  private keepTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly file: string;

  constructor(
    private readonly o: {
      preload: string;
      page: { url: string } | { file: string };
      dir: string;
      /** Which entries are open in a tab now (for the sidebar). */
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
    ipcMain.on("write:tab", (_e, to: unknown) => {
      this.go(to as WriteTabTo);
    });
    // The page saved a tab being closed: now it goes.
    ipcMain.on("write:tab-closed", (_e, entry: unknown) => {
      if (typeof entry === "string") this.drop(entry);
    });
  }

  /** The window as it was last time: its tabs, and up if it was. */
  restore(): void {
    let kept: Kept | null;
    try {
      kept = keptOf(JSON.parse(readFileSync(this.file, "utf8")));
    } catch {
      return;
    }
    if (!kept?.tabs.length) return;
    this.tabs = kept.tabs;
    this.active = kept.active && this.tabs.includes(kept.active) ? kept.active : (this.tabs[0] ?? null);
    this.bounds = kept.bounds;
    const win = this.window();
    if (kept.shown) win.once("ready-to-show", () => win.showInactive());
    this.opened();
  }

  /** The entry in a tab (made if it isn't open), in front, the window up and with the keyboard. */
  show(entry: string): void {
    if (!this.tabs.includes(entry)) this.tabs.push(entry);
    this.active = entry;
    const win = this.window();
    if (win.webContents.isLoading()) win.once("ready-to-show", () => this.raise(win));
    else this.raise(win);
    this.opened();
  }

  private raise(win: BrowserWindow): void {
    win.show();
    win.focus();
  }

  /** Another tab in front: by entry, a step along, or by place (-1: the last). */
  private go(to: WriteTabTo): void {
    const at = this.active ? this.tabs.indexOf(this.active) : -1;
    const n = this.tabs.length;
    if (!n) return;
    if ("entry" in to && this.tabs.includes(to.entry)) this.active = to.entry;
    else if ("step" in to) this.active = this.tabs[(at + to.step + n) % n] ?? this.active;
    else if ("index" in to) this.active = this.tabs.at(to.index) ?? this.active;
    this.opened();
  }

  /** A tab closed: the one after it in front (or before, at the end); the last, the window away. */
  private drop(entry: string): void {
    const at = this.tabs.indexOf(entry);
    if (at < 0) return;
    this.tabs.splice(at, 1);
    this.closed.push(entry);
    if (this.active === entry) this.active = this.tabs[Math.min(at, this.tabs.length - 1)] ?? null;
    if (!this.tabs.length) this.win?.hide();
    this.opened();
  }

  private window(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win;
    const win = new BrowserWindow({
      ...(this.bounds ?? { width: WIDTH, height: HEIGHT }),
      minWidth: 480,
      minHeight: 240,
      title: "Writing",
      show: false,
      // Our own frame, as Obsidian has: no title bar, the window's buttons inset over the tabs.
      titleBarStyle: "hiddenInset",
      trafficLightPosition: { x: 12, y: 13 },
      webPreferences: { preload: this.o.preload, sandbox: false },
    });
    win.setContentProtection(true); // never in a screen capture, nor shared
    // Links open in the browser, not here.
    win.webContents.on("will-navigate", (e) => {
      e.preventDefault();
    });
    this.watch(win);
    if ("url" in this.o.page) void win.loadURL(`${this.o.page.url}#write`);
    else void win.loadFile(this.o.page.file, { hash: "write" });
    win.webContents.on("did-finish-load", () => {
      this.tell();
    });
    this.win = win;
    return win;
  }

  private watch(win: BrowserWindow): void {
    win.webContents.on("before-input-event", (e, input) => {
      const key = tabKey(input);
      if (!key) return;
      e.preventDefault();
      if (key === "close") {
        if (this.active) win.webContents.send("write:close-tab", this.active);
      } else if (key === "reopen") {
        usedMain("write.tab-reopen", "⌘⇧T");
        const back = this.closed.pop();
        if (back) this.show(back);
      } else {
        usedMain("write.tab", "step" in key ? "⌃⇥" : "⌘1–9");
        this.go(key);
      }
    });
    // The close button (or the menu's): put away, tabs and all. As the app quits, it just goes.
    win.on("close", (e) => {
      if (this.quitting) return;
      e.preventDefault();
      win.hide();
    });
    win.on("show", () => this.dock());
    win.on("hide", () => this.dock());
    win.on("moved", () => this.keepSoon());
    win.on("resized", () => this.keepSoon());
  }

  /** The tabs changed: the page, the sidebar, and next time's. */
  private opened(): void {
    this.tell();
    this.o.changed([...this.tabs]);
    this.keepSoon();
  }

  private tell(): void {
    this.win?.webContents.send("write:tabs", { tabs: [...this.tabs], active: this.active });
  }

  /** In the Dock while the window's up, with context's icon (resources/icon.svg; the PNG from it by
   *  `rsvg-convert -w 1024 icon.svg -o icon.png`), not Electron's. */
  private dock(): void {
    const up = this.win?.isVisible() ?? false;
    if (process.platform !== "darwin") return this.keepSoon();
    app.setActivationPolicy(up ? "regular" : "accessory");
    if (up) app.dock.setIcon(join(app.getAppPath(), "resources", "icon.png"));
    this.keepSoon();
  }

  private keepSoon(): void {
    clearTimeout(this.keepTimer);
    this.keepTimer = setTimeout(() => {
      const win = this.win && !this.win.isDestroyed() ? this.win : null;
      if (win) this.bounds = win.getBounds();
      const kept: Kept = { tabs: this.tabs, active: this.active, shown: win?.isVisible() ?? false };
      try {
        writeAtomic(this.file, JSON.stringify(this.bounds ? { ...kept, bounds: this.bounds } : kept));
      } catch (e) {
        console.warn("[writing] couldn't keep the writing window", e);
      }
    }, KEEP_MS);
  }

  /** What the page hears (the log's events, as the sidebar does). */
  push<K extends keyof Pushes>(channel: K, payload: Pushes[K]): void {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send(channel, payload);
  }
}
