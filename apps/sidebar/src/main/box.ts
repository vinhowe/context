// The pedal box: pressing a pedal twice opens it over the sidebar's display, the screen darkened behind
// it, and it takes the keyboard (a panel, so it can without pulling you across Spaces). What's
// typed or picked goes to the page, which records it (pedals.ts there); then the keyboard goes
// back to the app you were in.
import { join } from "node:path";
import { BrowserWindow, ipcMain, type Display } from "electron";
import type { BoxAnswer, BoxShow } from "$shared/ipc";
import { BOX_PAGE } from "./boxpage.js";

export class PedalBox {
  private win: BrowserWindow | null = null;
  private open: BoxShow | null = null;

  constructor(
    private readonly o: {
      preloadDir: string;
      display: () => Display;
      answer: (a: BoxAnswer) => void;
      /** Give the keyboard back to the app you were in. */
      yieldKey: () => void;
    },
  ) {
    ipcMain.on("box:answer", (_e, value: unknown) => {
      this.close(typeof value === "string" ? value : null);
    });
  }

  show(what: BoxShow): void {
    this.open = what;
    const win = this.window();
    win.setBounds(this.o.display().bounds);
    const send = () => win.webContents.send("box:show", what);
    if (win.webContents.isLoading()) win.webContents.once("did-finish-load", send);
    else send();
    win.show();
    win.focus();
    win.webContents.focus();
  }

  private close(value: string | null): void {
    const was = this.open;
    this.open = null;
    this.win?.hide();
    this.o.yieldKey();
    if (!was || !value) return;
    this.o.answer(was.kind === "name" ? { kind: "name", task: was.task, text: value } : { kind: "pick", task: value });
  }

  private window(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win;
    const win = new BrowserWindow({
      ...this.o.display().bounds,
      show: false,
      frame: false,
      transparent: true,
      roundedCorners: false,
      hasShadow: false,
      resizable: false,
      movable: false,
      skipTaskbar: true,
      hiddenInMissionControl: true,
      ...(process.platform === "darwin" ? { type: "panel" as const } : {}),
      webPreferences: { preload: join(this.o.preloadDir, "box.mjs"), sandbox: false, backgroundThrottling: false },
    });
    win.setAlwaysOnTop(true, "screen-saver");
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    win.on("blur", () => {
      if (this.open) this.close(null);
    });
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(BOX_PAGE)}`);
    this.win = win;
    return win;
  }
}
