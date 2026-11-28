// The dedicated Agents window: a real, resizable macOS window (like WritingWindows) hosting
// `@context/agents` on the same Electron process as the Sidebar edge strip.
// Summoned via `ga`, `gA`, `gi`, `gv`, `:agents`, `:issues`, or the top-right Header button.
// Pre-warmed hidden after the Sidebar loads so opening is instant; closing hides it so running
// sessions and the live issues stream stay warm; bounds persist in `agents-window.json`.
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
  shown?: boolean;
  focused?: boolean;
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
  private keptShown = false;
  private keptFocused = false;
  /** Optional float-on-top toggle (⌘⇧P). Defaults to false so Agents behaves like a normal macOS window. */
  private pinned = false;
  private pending: AgentsOpenTarget | null = null;
  private readyToShow = false;
  private rendererReady = false;
  private showWhenReady: "focus" | "inactive" | false = false;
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
    ipcMain.on("agents:ready", (e) => {
      if (this.win && !this.win.isDestroyed() && e.sender === this.win.webContents) {
        this.onRendererReady(this.win);
      }
    });
  }

  isVisible(): boolean {
    return Boolean(this.win && !this.win.isDestroyed() && this.win.isVisible());
  }

  send(channel: string, payload: unknown): void {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send(channel, payload);
  }

  /** Reopen the window as it was before restart (focused or inactive). Returns true if restored. */
  restore(): boolean {
    if (!this.keptShown) return false;
    const win = this.window();
    win.webContents.setBackgroundThrottling(false);
    const mode = this.keptFocused ? "focus" : "inactive";
    if (this.readyToShow) {
      if (mode === "focus") this.raise(win);
      else this.showInactive(win);
    } else {
      this.showWhenReady = mode;
    }
    return true;
  }

  /** Synchronously flush current visibility, focus, and bounds (called right before restart). */
  flush(): void {
    clearTimeout(this.keepTimer);
    this.saveState();
  }

  /** Pre-create the hidden window in the background so the first `gi` / `ga` opens immediately. */
  warm(): void {
    if (this.win && !this.win.isDestroyed()) return;
    this.window();
  }

  show(target: AgentsOpenTarget = { kind: "focus" }): void {
    const win = this.window();
    win.webContents.setBackgroundThrottling(false);
    if (this.rendererReady) this.navigate(win, target);
    else if (target.kind !== "focus") this.pending = target;
    if (this.readyToShow) this.raise(win);
    else this.showWhenReady = "focus";
  }

  private navigate(win: BrowserWindow, target: AgentsOpenTarget): void {
    if (target.kind !== "focus") win.webContents.send("agents:navigate", target);
  }

  private onReadyToShow(win: BrowserWindow): void {
    this.readyToShow = true;
    const mode = this.showWhenReady;
    this.showWhenReady = false;
    if (mode === "focus") this.raise(win);
    else if (mode === "inactive") this.showInactive(win);
    else this.maybeThrottleHidden(win);
  }

  private onRendererReady(win: BrowserWindow): void {
    this.rendererReady = true;
    if (this.pending) this.navigate(win, this.pending);
    this.pending = null;
    this.maybeThrottleHidden(win);
  }

  private maybeThrottleHidden(win: BrowserWindow): void {
    if (this.readyToShow && this.rendererReady && !this.showWhenReady && !win.isVisible() && !win.isDestroyed()) {
      win.webContents.setBackgroundThrottling(true);
    }
  }

  private resetWindow(): void {
    this.win = null;
    this.readyToShow = false;
    this.rendererReady = false;
    this.showWhenReady = false;
    this.pending = null;
  }

  private showInactive(win: BrowserWindow): void {
    if (win.isDestroyed()) return;
    win.webContents.setBackgroundThrottling(false);
    win.setAlwaysOnTop(this.pinned, "floating");
    win.showInactive();
  }

  private raise(win: BrowserWindow): void {
    if (win.isDestroyed()) return;
    win.webContents.setBackgroundThrottling(false);
    win.setAlwaysOnTop(this.pinned, "floating");
    win.show();
    if (process.platform === "darwin") app.focus({ steal: true });
    win.focus();
    win.webContents.focus();
  }

  private window(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win;
    this.readyToShow = false;
    this.rendererReady = false;
    this.showWhenReady = false;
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
      // Keep unthrottled while loading hidden so pre-warm finishes at full speed; re-throttled once idle.
      webPreferences: { preload: this.o.preload, sandbox: false, backgroundThrottling: false },
    });
    if (this.pinned) win.setAlwaysOnTop(true, "floating");
    nativeTheme.on("updated", () => {
      if (!win.isDestroyed()) win.setBackgroundColor(surfaceColor());
    });
    win.webContents.on("will-navigate", (e) => {
      e.preventDefault();
    });
    win.webContents.on("did-start-navigation", (_e, _url, isInPlace) => {
      if (!isInPlace && this.win === win) this.rendererReady = false;
    });
    win.once("ready-to-show", () => {
      if (!win.isDestroyed() && this.win === win) this.onReadyToShow(win);
    });
    this.watch(win);
    void win.loadURL(`${this.o.page}#agents`);
    this.win = win;
    return win;
  }

  private watch(win: BrowserWindow): void {
    win.webContents.on("before-input-event", (e, input) => {
      if (input.type === "keyDown" && input.meta && input.shift && !input.alt && input.key.toLowerCase() === "p") {
        e.preventDefault();
        this.pinned = !this.pinned;
        win.setAlwaysOnTop(this.pinned, "floating");
      }
    });
    win.on("close", (e) => {
      if (this.quitting) return;
      e.preventDefault();
      win.hide();
    });
    win.on("closed", () => {
      if (this.win === win) this.resetWindow();
    });
    win.on("show", () => {
      this.o.onVisibilityChange();
      this.saveState();
    });
    win.on("hide", () => {
      if (!win.isDestroyed()) win.webContents.setBackgroundThrottling(true);
      this.o.onVisibilityChange();
      this.saveState();
    });
    win.on("moved", () => this.keepSoon());
    win.on("resized", () => this.keepSoon());
  }

  private loadBounds(): void {
    try {
      const kept = JSON.parse(readFileSync(this.file, "utf8")) as Kept;
      if (kept.bounds) this.bounds = kept.bounds;
      if (typeof kept.shown === "boolean") this.keptShown = kept.shown;
      if (typeof kept.focused === "boolean") this.keptFocused = kept.focused;
    } catch {
      // First launch.
    }
  }

  private saveState(): void {
    const win = this.win && !this.win.isDestroyed() ? this.win : null;
    if (win) this.bounds = win.getBounds();
    const shown = Boolean(win?.isVisible());
    const focused = shown && Boolean(win?.isFocused());
    try {
      writeAtomic(this.file, JSON.stringify({ bounds: this.bounds, shown, focused }));
    } catch (e) {
      console.warn("[agents] couldn't keep the agents window state", e);
    }
  }

  private keepSoon(): void {
    clearTimeout(this.keepTimer);
    this.keepTimer = setTimeout(() => {
      this.saveState();
    }, KEEP_MS);
  }
}
