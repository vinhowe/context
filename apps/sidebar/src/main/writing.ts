// Writing windows: an entry in a window of its own, to write at length (the renderer's writing
// page, lib/writing/). One window per entry; opening it again brings that window up. Each gets the
// log's events as the sidebar does, so its saves and everyone else's reach both; the sidebar is
// told which entries are open, so their rows say so and aren't edited there meanwhile. A window
// saves as you pause, and as it closes: closing loses nothing. Never in a screenshot (as the
// sidebar isn't): it may be a private thread's.
import { BrowserWindow, ipcMain } from "electron";
import type { Pushes } from "$shared/ipc";

const WIDTH = 680;
const HEIGHT = 780;

export class WritingWindows {
  private readonly open = new Map<string, BrowserWindow>();

  constructor(
    private readonly o: {
      preload: string;
      page: { url: string } | { file: string };
      /** Which entries are open in a window now (for the sidebar). */
      changed: (entries: string[]) => void;
    },
  ) {
    ipcMain.on("write:open", (_e, entry: unknown) => {
      if (typeof entry === "string" && entry) this.show(entry);
    });
  }

  /** The entry's window, made if it isn't open, and brought to the front. */
  show(entry: string): void {
    const had = this.open.get(entry);
    if (had && !had.isDestroyed()) {
      had.show();
      had.focus();
      return;
    }
    const win = new BrowserWindow({
      width: WIDTH,
      height: HEIGHT,
      minWidth: 360,
      minHeight: 240,
      title: "Writing",
      show: false,
      backgroundColor: "#00000000",
      webPreferences: { preload: this.o.preload, sandbox: false },
    });
    win.setContentProtection(true); // never in a screenshot, nor shared
    win.once("ready-to-show", () => {
      win.show();
      win.focus();
    });
    win.on("closed", () => {
      this.open.delete(entry);
      this.o.changed([...this.open.keys()]);
    });
    // Links open in the browser, not here.
    win.webContents.on("will-navigate", (e) => {
      e.preventDefault();
    });
    const hash = `write=${encodeURIComponent(entry)}`;
    if ("url" in this.o.page) void win.loadURL(`${this.o.page.url}#${hash}`);
    else void win.loadFile(this.o.page.file, { hash });
    this.open.set(entry, win);
    this.o.changed([...this.open.keys()]);
  }

  /** What every window hears (the log's events, as the sidebar does). */
  push<K extends keyof Pushes>(channel: K, payload: Pushes[K]): void {
    for (const w of this.open.values()) if (!w.isDestroyed()) w.webContents.send(channel, payload);
  }
}
