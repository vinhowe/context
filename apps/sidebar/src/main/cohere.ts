// Cohering on the desktop (cohere.ts in shared): the table, the day's cards laid out over the screen
// (#cohere-spread), in a window of its own, never in a screenshot. Made at the start and kept hidden
// (its shaders are ready before it's first wanted); shown by a click on the sidebar's band of cards,
// :deal, or a reminder's notification (remind.ts), with the keyboard while it's up; Esc puts it away
// and gives the keyboard back. It hears the log's events, as the sidebar does.
import { BrowserWindow, ipcMain, type Display, type Rectangle } from "electron";
import type { Id } from "$shared/model";
import { watchReminders } from "./remind.js";
import type { EventLog } from "./store.js";

type Page = { url: string } | { file: string };

/** A transparent panel over everything, on every Space, never in a screen capture. */
function panel(o: { preload: string; page: Page; hash: string; bounds: Rectangle; focusable: boolean }): BrowserWindow {
  const win = new BrowserWindow({
    ...o.bounds,
    show: false,
    frame: false,
    transparent: true,
    roundedCorners: false,
    focusable: o.focusable,
    hasShadow: false,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    hiddenInMissionControl: true,
    ...(process.platform === "darwin" ? { type: "panel" as const } : {}),
    webPreferences: { preload: o.preload, sandbox: false, backgroundThrottling: false },
  });
  win.setContentProtection(true);
  win.setAlwaysOnTop(true, "screen-saver");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false, skipTransformProcessType: true });
  win.webContents.on("will-navigate", (e) => {
    e.preventDefault();
  });
  if ("url" in o.page) void win.loadURL(`${o.page.url}#${o.hash}`);
  else void win.loadFile(o.page.file, { hash: o.hash });
  return win;
}

export class CohereTable {
  private spread: BrowserWindow | null = null;

  constructor(
    private readonly o: {
      preload: string;
      page: Page;
      log: EventLog;
      display: () => Display;
      /** The sidebar is hidden: no table. */
      away: () => boolean;
      /** Give the keyboard back to the app it came from. */
      yieldKey: () => void;
    },
  ) {
    ipcMain.on("cohere:open", (_e, entry: unknown) => {
      this.open(typeof entry === "string" ? entry : null);
    });
    ipcMain.on("cohere:close", () => {
      this.close();
    });
  }

  /** Made now, hidden: it gets ready. */
  start(): void {
    const spread = panel({ ...this.o, hash: "cohere-spread", bounds: this.o.display().workArea, focusable: true });
    this.spread = spread;
    this.o.log.onChange((evs) => {
      if (!spread.isDestroyed()) spread.webContents.send("store:events", evs);
    });
    watchReminders(this.o.log, (entry) => {
      this.open(entry);
    });
  }

  /** The table up, with the keyboard; `report`: at that card, to say how it went. */
  open(report: Id | null = null): void {
    const spread = this.spread;
    if (!spread || spread.isDestroyed() || this.o.away()) return;
    spread.setBounds(this.o.display().workArea);
    spread.webContents.send("cohere:open", report);
    spread.show();
    spread.focus();
  }

  private close(): void {
    const spread = this.spread;
    if (!spread || spread.isDestroyed() || !spread.isVisible()) return;
    spread.hide();
    this.o.yieldKey();
  }
}
