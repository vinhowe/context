// The tasks, in view over everything (every Space, fullscreen apps too) while the sidebar is
// docked (hidden or undocked, they're put away with it, and the room is given back): the current
// task's color around the sidebar's display (the part windows use: below the menu bar, above the
// Dock; square-cornered), and along the bottom, in the room the window manager keeps clear for it
// (wm.ts), the last few tasks and the current one (borderpage.ts). The mouse passes through,
// except over a bubble: hovering one previews it, clicking an earlier one goes back to it. Nothing
// with no tasks at all. The page says what they are and what they're called (taskwords.ts there).
import { join } from "node:path";
import { BrowserWindow, ipcMain, type Display } from "electron";
import type { NearShot, TaskStrip } from "$shared/ipc";
import { BORDER_PAGE } from "./borderpage.js";

/** The border flashes at most this often. */
const FLASH_MS = 20_000;
/** How often to look whether the Dock is up, while the row shows. */
const DOCK_MS = 200;

export class TaskBorder {
  private win: BrowserWindow | null = null;
  private shown: TaskStrip | null = null;
  private flashedAt = 0;
  private dockTimer: ReturnType<typeof setInterval> | null = null;
  private dockWas = false;

  constructor(
    private readonly o: {
      preloadDir: string;
      display: () => Display;
      /** Back to an earlier task, its bubble clicked. */
      pick: (task: string) => void;
      /** "No task" clicked: the picker, as F16 opens it. */
      openPicker: () => void;
      /** Name a task, its bubble right-clicked (the pedal box's name box). */
      name: (task: string, color: string) => void;
      /** The sidebar is hidden or undocked: the border and the row are put away with it. */
      away: () => boolean;
      /** Is the Dock up? While it is, the row steps aside (dock.ts). */
      dockUp?: () => Promise<boolean>;
    },
  ) {
    ipcMain.on("border:hover", (_e, over: unknown) => {
      this.win?.setIgnoreMouseEvents(over !== true, { forward: true });
    });
    ipcMain.on("border:picker", () => {
      this.o.openPicker();
    });
    ipcMain.on("border:pick", (_e, task: unknown) => {
      if (typeof task === "string") this.o.pick(task);
    });
    ipcMain.on("border:name", (_e, task: unknown, color: unknown) => {
      if (typeof task === "string" && typeof color === "string") this.o.name(task, color);
    });
  }

  show(strip: TaskStrip | null): void {
    this.shown = strip;
    const away = this.o.away();
    this.watchDock(strip !== null && !away);
    if (!strip || away) {
      this.win?.hide();
      return;
    }
    const win = this.window();
    win.setBounds(this.o.display().workArea);
    const send = () => win.webContents.send("border:show", strip);
    if (win.webContents.isLoading()) win.webContents.once("did-finish-load", send);
    else send();
    win.showInactive();
  }

  /** Another window came to the front, or its title changed: the border flashes once (a quarter, then whole), to
   *  say "is this still the task?", at most every FLASH_MS. */
  flash(): void {
    const now = Date.now();
    if (!this.shown || now - this.flashedAt < FLASH_MS) return;
    this.flashedAt = now;
    this.win?.webContents.send("border:flash");
  }

  /** While the row shows, whether the Dock is up, told to the page when it changes. */
  private watchDock(on: boolean): void {
    const up = this.o.dockUp;
    if (!on || !up) {
      if (this.dockTimer) clearInterval(this.dockTimer);
      this.dockTimer = null;
      return;
    }
    // One look at a time: a slow answer isn't asked again until it's in.
    let asking = false;
    this.dockTimer ??= setInterval(() => {
      if (asking) return;
      asking = true;
      void up().then((now) => {
        asking = false;
        if (now === this.dockWas) return;
        this.dockWas = now;
        this.win?.webContents.send("border:dock", now);
      });
    }, DOCK_MS);
  }

  /** A task's replay in the middle of the screen (its mark in Today's log hovered; none: stop). */
  replay(near: NearShot[], color: string): void {
    this.win?.webContents.send("border:replay", near, color);
  }

  /** The display changed, or the sidebar was hidden, shown, docked or undocked: again. */
  relayout(): void {
    this.show(this.shown);
  }

  private window(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win;
    const win = new BrowserWindow({
      ...this.o.display().workArea,
      show: false,
      frame: false,
      transparent: true,
      roundedCorners: false,
      focusable: false,
      hasShadow: false,
      resizable: false,
      movable: false,
      skipTaskbar: true,
      hiddenInMissionControl: true,
      ...(process.platform === "darwin" ? { type: "panel" as const } : {}),
      webPreferences: { preload: join(this.o.preloadDir, "border.mjs"), sandbox: false, backgroundThrottling: false },
    });
    win.setIgnoreMouseEvents(true, { forward: true });
    win.setContentProtection(true); // never in a screenshot (shots.ts), nor shared
    win.setAlwaysOnTop(true, "screen-saver");
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(BORDER_PAGE)}`);
    this.win = win;
    return win;
  }
}
