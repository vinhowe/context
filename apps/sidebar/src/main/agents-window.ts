// The dedicated Agents window: a real, resizable macOS window (like WritingWindows) hosting
// `@context/agents` on the same Electron process and LiveStore as the Sidebar edge strip.
// Summoned via `ga`, `gA`, `:agents`, `:agent`, or the top-right Header button. Closing hides it
// so running sessions stay warm; bounds persist in `agents-window.json`.
import { app, BrowserWindow, ipcMain, nativeTheme, type Rectangle } from "electron";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentsOpenTarget } from "$shared/ipc";
import { writeAtomic } from "./files.js";

const WIDTH = 1120;
const HEIGHT = 760;
const KEEP_MS = 500;

interface Kept {
  bounds?: Rectangle;
  pinned?: boolean;
}

const surfaceColor = () => (nativeTheme.shouldUseDarkColors ? "#171717" : "#fafafa");

function isAgentsOpenTarget(value: unknown): value is AgentsOpenTarget {
  if (typeof value !== "object" || value === null || !("kind" in value)) return false;
  const kind = value.kind;
  return kind === "focus" || kind === "thread" || kind === "draft" || kind === "issues";
}

export class AgentsWindow {
  private win: BrowserWindow | null = null;
  private bounds: Rectangle | undefined;
  /** Stay above other apps when defocused so live Agents/Issues don't vanish behind them (⌘⇧P toggles). */
  private pinned = true;
  private pending: AgentsOpenTarget | null = null;
  private quitting = false;
  private keepTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly file: string;

  constructor(
    private readonly o: {
      preload: string;
      page: string;
      dir: string;
      onVisibilityChange: () => void;
    },
  ) {
    this.file = join(o.dir, "agents-window.json");
    this.loadBounds();
    app.on("before-quit", () => {
      this.quitting = true;
    });
    ipcMain.on("agents:open", (_e, target: unknown) => {
      this.show(isAgentsOpenTarget(target) ? target : { kind: "focus" });
    });
  }

  isVisible(): boolean {
    return Boolean(this.win && !this.win.isDestroyed() && this.win.isVisible());
  }

  send(channel: string, payload: unknown): void {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send(channel, payload);
  }

  show(target: AgentsOpenTarget = { kind: "focus" }): void {
    const win = this.window();
    if (win.webContents.isLoading()) {
      this.pending = target;
      win.once("ready-to-show", () => this.raise(win));
    } else {
      this.raise(win);
      if (target.kind !== "focus") win.webContents.send("agents:navigate", target);
    }
  }

  private raise(win: BrowserWindow): void {
    if (win.isDestroyed()) return;
    win.setAlwaysOnTop(this.pinned, "floating");
    win.show();
    win.focus();
    win.webContents.focus();
  }

  private window(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win;
    const win = new BrowserWindow({
      ...(this.bounds ?? { width: WIDTH, height: HEIGHT }),
      minWidth: 680,
      minHeight: 420,
      title: "Agents",
      backgroundColor: surfaceColor(),
      show: false,
      acceptFirstMouse: true,
      alwaysOnTop: this.pinned,
      titleBarStyle: "hiddenInset",
      trafficLightPosition: { x: 14, y: 18 },
      webPreferences: { preload: this.o.preload, sandbox: false },
    });
    if (this.pinned) win.setAlwaysOnTop(true, "floating");
    nativeTheme.on("updated", () => {
      if (!win.isDestroyed()) win.setBackgroundColor(surfaceColor());
    });
    win.webContents.on("will-navigate", (e) => {
      e.preventDefault();
    });
    this.watch(win);
    void win.loadURL(`${this.o.page}#agents`);
    win.webContents.on("did-finish-load", () => {
      if (this.pending && this.pending.kind !== "focus") {
        win.webContents.send("agents:navigate", this.pending);
      }
      this.pending = null;
    });
    this.win = win;
    return win;
  }

  private watch(win: BrowserWindow): void {
    win.webContents.on("before-input-event", (e, input) => {
      if (input.type === "keyDown" && input.meta && input.shift && !input.alt && input.key.toLowerCase() === "p") {
        e.preventDefault();
        this.pinned = !this.pinned;
        win.setAlwaysOnTop(this.pinned, "floating");
        this.keepSoon();
      }
    });
    win.on("close", (e) => {
      if (this.quitting) return;
      e.preventDefault();
      win.hide();
    });
    win.on("show", () => this.o.onVisibilityChange());
    win.on("hide", () => this.o.onVisibilityChange());
    win.on("moved", () => this.keepSoon());
    win.on("resized", () => this.keepSoon());
  }

  private loadBounds(): void {
    try {
      const kept = JSON.parse(readFileSync(this.file, "utf8")) as Kept;
      if (kept.bounds) this.bounds = kept.bounds;
      if (typeof kept.pinned === "boolean") this.pinned = kept.pinned;
    } catch {
      // First launch.
    }
  }

  private keepSoon(): void {
    clearTimeout(this.keepTimer);
    this.keepTimer = setTimeout(() => {
      const win = this.win && !this.win.isDestroyed() ? this.win : null;
      if (!win) return;
      this.bounds = win.getBounds();
      try {
        writeAtomic(this.file, JSON.stringify({ bounds: this.bounds, pinned: this.pinned }));
      } catch (e) {
        console.warn("[agents] couldn't keep the agents window bounds", e);
      }
    }, KEEP_MS);
  }
}
