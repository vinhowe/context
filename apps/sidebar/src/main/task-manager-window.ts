// Dedicated Task Manager window (#tasks): runs in its own tiny renderer process so polling and
// table updates never inflate the Context shell's memory/DOM/CPU metrics, and lets users watch
// live memory side-by-side with Canvas, Agents, and Browser tabs.
import { BrowserWindow, nativeTheme, type Rectangle, type WebContents } from "electron";
import { join } from "node:path";
import { watchRenderer } from "./diag.js";
import { SessionStore } from "./session.js";

const WIDTH = 860;
const HEIGHT = 560;

interface KeptBounds {
  bounds?: Rectangle;
}

const surfaceColor = () => (nativeTheme.shouldUseDarkColors ? "#171717" : "#fafafa");

export class TaskManagerWindow {
  private win: BrowserWindow | null = null;
  private bounds: Rectangle | undefined;
  private readonly session: SessionStore<KeptBounds>;

  constructor(
    private readonly o: {
      readonly preload: string;
      readonly page: string;
      readonly dir: string;
      readonly onOpenChange: (open: boolean) => void;
      readonly onWindowCreated?: (win: BrowserWindow) => void;
    },
  ) {
    this.session = new SessionStore(join(o.dir, "task-manager-window.json"), "task-manager", () => ({
      ...(this.bounds ? { bounds: this.bounds } : {}),
    }));
    const raw = this.session.readRaw();
    if (raw && typeof raw === "object" && "bounds" in raw) {
      this.bounds = (raw as KeptBounds).bounds;
    }
  }

  webContents(): WebContents | null {
    return this.win && !this.win.isDestroyed() ? this.win.webContents : null;
  }

  send(channel: string, payload: unknown): void {
    const wc = this.webContents();
    if (wc && !wc.isDestroyed()) wc.send(channel, payload);
  }

  show(): void {
    if (this.win && !this.win.isDestroyed()) {
      if (this.win.isMinimized()) this.win.restore();
      this.win.show();
      this.win.focus();
      return;
    }

    const win = new BrowserWindow({
      ...(this.bounds ?? { width: WIDTH, height: HEIGHT }),
      minWidth: 640,
      minHeight: 380,
      title: "Task Manager",
      titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
      trafficLightPosition: { x: 14, y: 13 },
      backgroundColor: surfaceColor(),
      show: false,
      webPreferences: { preload: this.o.preload, sandbox: false },
    });
    this.win = win;
    this.o.onWindowCreated?.(win);
    watchRenderer(win.webContents, "task-manager");

    win.webContents.on("will-navigate", (e) => {
      e.preventDefault();
    });
    win.on("resize", () => {
      if (!win.isDestroyed()) this.bounds = win.getBounds();
    });
    win.on("move", () => {
      if (!win.isDestroyed()) this.bounds = win.getBounds();
    });
    this.session.watchWindow(win);

    win.once("ready-to-show", () => {
      if (!win.isDestroyed()) {
        win.show();
        win.focus();
      }
    });
    win.on("closed", () => {
      this.win = null;
      this.o.onOpenChange(false);
    });

    this.o.onOpenChange(true);
    void win.loadURL(`${this.o.page}#tasks`);
  }

  close(): void {
    if (this.win && !this.win.isDestroyed()) this.win.close();
  }
}
