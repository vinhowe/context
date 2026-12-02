// The dedicated Agents window: a real, resizable macOS window (like WritingWindows) hosting
// `@context/agents` on the same Electron process as the Sidebar edge strip.
// Summoned via `ga`, `gA`, `gi`, `gv`, `:agents`, `:issues`, or the top-right Header button.
// Pre-warmed hidden after the Sidebar loads so opening is instant; closing hides it so running
// sessions and the live issues stream stay warm; bounds persist in `agents-window.json`.
import { app, BrowserWindow, ipcMain, nativeTheme, type Rectangle } from "electron";
import { join } from "node:path";
import type { AgentsOpenTarget } from "$shared/ipc";
import { SessionStore } from "./session.js";

const WIDTH = 1120;
const HEIGHT = 760;

interface Kept {
  bounds?: Rectangle;
  shown?: boolean;
  focused?: boolean;
}

const surfaceColor = () => (nativeTheme.shouldUseDarkColors ? "#171717" : "#fafafa");

function isAgentsOpenTarget(value: unknown): value is AgentsOpenTarget {
  if (typeof value !== "object" || value === null || !("kind" in value)) return false;
  const kind = value.kind;
  return (
    kind === "focus" ||
    kind === "outliner" ||
    kind === "canvas" ||
    kind === "thread" ||
    kind === "draft" ||
    kind === "issues"
  );
}

export class AgentsWindow {
  private win: BrowserWindow | null = null;
  private bounds: Rectangle | undefined;
  private keptShown = false;
  private keptFocused = false;
  /** Optional float-on-top toggle (⌘⇧P). Defaults to false so Agents behaves like a normal macOS window. */
  private pinned = false;
  private minimized = false;
  private pending: AgentsOpenTarget | null = null;
  private readyToShow = false;
  private rendererReady = false;
  private showWhenReady: "focus" | "inactive" | false = false;
  private quitting = false;
  private readonly session: SessionStore<Kept>;

  constructor(
    private readonly o: {
      preload: string;
      page: string;
      dir: string;
      onVisibilityChange: () => void;
    },
  ) {
    this.session = new SessionStore(join(o.dir, "agents-window.json"), "agents", () => this.snapshot());
    this.loadState();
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

  isMinimized(): boolean {
    return Boolean(this.win && !this.win.isDestroyed() && (this.minimized || this.win.isMinimized()));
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
    this.minimized = false;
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
    if (win.isMinimized()) win.restore();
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
      title: "Context",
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
      this.minimized = false;
      win.hide();
    });
    win.on("closed", () => {
      if (this.win === win) this.resetWindow();
    });
    win.on("minimize", () => {
      this.minimized = true;
      this.o.onVisibilityChange();
    });
    win.on("restore", () => {
      this.minimized = false;
      this.o.onVisibilityChange();
    });
    win.on("show", () => {
      this.minimized = false;
      this.o.onVisibilityChange();
    });
    win.on("hide", () => {
      if (!win.isDestroyed()) win.webContents.setBackgroundThrottling(true);
      this.o.onVisibilityChange();
    });
    this.session.watchWindow(win);
  }

  private loadState(): void {
    const raw = this.session.readRaw();
    if (typeof raw !== "object" || raw === null) return;
    const kept = raw as Kept;
    if (kept.bounds) this.bounds = kept.bounds;
    if (typeof kept.shown === "boolean") this.keptShown = kept.shown;
    if (typeof kept.focused === "boolean") this.keptFocused = kept.focused;
  }

  private snapshot(): Kept {
    const win = this.win && !this.win.isDestroyed() ? this.win : null;
    if (win) this.bounds = win.getBounds();
    const shown = Boolean(win?.isVisible());
    const focused = shown && Boolean(win?.isFocused());
    return { ...(this.bounds ? { bounds: this.bounds } : {}), shown, focused };
  }
}
