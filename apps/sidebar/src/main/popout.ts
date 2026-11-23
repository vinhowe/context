// Windows of their own (⌃w T, :window): the outline in a plain, resizable window beside the
// sidebar, the same page at #window/<thread> (empty: glance), on the same log, kept up to date as
// the sidebar is. The sidebar stays as it is; a window is moved and closed as any window is.
// Requests about the sidebar's own window (the keyboard, its width, its layout) are the sidebar's
// alone (ipc.ts).
import { BrowserWindow, ipcMain } from "electron";
import type { Pushes } from "$shared/ipc";

const WIDTH = 720;
const HEIGHT = 820;
/** Each new one this far down and right of the last, so they don't sit exactly on top. */
const STEP = 24;

export interface PopOutOptions {
  preload: string;
  page: { url: string } | { file: string };
}

export class PopOuts {
  private readonly wins = new Set<BrowserWindow>();

  constructor(private readonly o: PopOutOptions) {
    ipcMain.on("win:pop-out", (_e, thread: unknown) => {
      this.open(typeof thread === "string" ? thread : "");
    });
  }

  /** What the log says now, to every window. */
  push<K extends keyof Pushes>(channel: K, payload: Pushes[K]): void {
    for (const w of this.wins) if (!w.isDestroyed()) w.webContents.send(channel, payload);
  }

  /** A new window at `thread` ("": glance), up and with the keyboard. */
  open(thread: string): void {
    const n = this.wins.size;
    const win = new BrowserWindow({
      width: WIDTH,
      height: HEIGHT,
      ...this.placed(n),
      minWidth: 320,
      minHeight: 240,
      title: "Threads",
      show: false,
      webPreferences: { preload: this.o.preload, sandbox: false },
    });
    win.setContentProtection(true); // as the sidebar: never in a screen capture, nor shared
    win.webContents.on("will-navigate", (e) => {
      e.preventDefault(); // links open in the browser, not here
    });
    this.wins.add(win);
    win.on("closed", () => this.wins.delete(win));
    win.once("ready-to-show", () => {
      win.show();
      win.focus();
    });
    const hash = `window/${thread}`;
    if ("url" in this.o.page) void win.loadURL(`${this.o.page.url}#${hash}`);
    else void win.loadFile(this.o.page.file, { hash });
  }

  /** Below and right of the newest one, if there's one. */
  private placed(n: number): { x?: number; y?: number } {
    const last = [...this.wins].at(-1);
    if (!n || !last || last.isDestroyed()) return {};
    const [x = 0, y = 0] = last.getPosition();
    return { x: x + STEP, y: y + STEP };
  }
}
