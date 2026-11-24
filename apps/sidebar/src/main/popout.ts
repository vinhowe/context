// Windows of their own (⌃w T, :window): the outline in a plain, resizable window beside the
// sidebar, the same page at #window/<thread> (empty: glance), on the same store (each window its
// own session of it). The sidebar stays as it is; a window is moved and closed as any window is.
// Requests about the sidebar's own window (the keyboard, its width, its layout) are the sidebar's
// alone (ipc.ts).
import { join } from "node:path";
import { BrowserWindow, ipcMain } from "electron";
import { pageUrl } from "./pages.js";

const WIDTH = 720;
const HEIGHT = 820;
/** Each new one this far down and right of the last, so they don't sit exactly on top. */
const STEP = 24;

/** Windows of their own, the same page as the sidebar's (main's build, in `here`): each its own
 *  session of the one store (docs/livestore.md). */
export function startPopOuts(here: string): void {
  new PopOuts({ preload: join(here, "../preload/index.mjs"), page: pageUrl() });
}

interface PopOutOptions {
  preload: string;
  page: string;
}

class PopOuts {
  private readonly wins = new Set<BrowserWindow>();

  constructor(private readonly o: PopOutOptions) {
    ipcMain.on("win:pop-out", (_e, thread: unknown) => {
      this.open(typeof thread === "string" ? thread : "");
    });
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
    // As the sidebar: out of screen captures until its page says it isn't in a private thread.
    win.setContentProtection(true);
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
    void win.loadURL(`${this.o.page}#${hash}`);
  }

  /** Below and right of the newest one, if there's one. */
  private placed(n: number): { x?: number; y?: number } {
    const last = [...this.wins].at(-1);
    if (!n || !last || last.isDestroyed()) return {};
    const [x = 0, y = 0] = last.getPosition();
    return { x: x + STEP, y: y + STEP };
  }
}
