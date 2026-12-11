// Windows of their own (⌃w T, :window): the outline in a plain, resizable window beside the
// sidebar, the same page at #window/<thread> (empty: glance), on the same store (each window its
// own session of it). The sidebar stays as it is; a window is moved and closed as any window is.
// Requests about the sidebar's own window (the keyboard, its width, its layout) are the sidebar's
// alone (ipc.ts).
import { join } from "node:path";
import { app, BrowserWindow, ipcMain, type Rectangle } from "electron";
import { watchRenderer } from "./diag.js";
import { pageUrl } from "./pages.js";
import { SessionStore } from "./session.js";

const WIDTH = 720;
const HEIGHT = 820;
/** Each new one this far down and right of the last, so they don't sit exactly on top. */
const STEP = 24;

interface KeptPopOut {
  thread: string;
  bounds?: Rectangle;
  focused?: boolean;
}

/** Windows of their own, the same page as the sidebar's (main's build, in `here`): each its own
 *  session of the one store (docs/livestore.md). */
export function startPopOuts(here: string, dir: string): PopOuts {
  return new PopOuts({ preload: join(here, "../preload/index.mjs"), page: pageUrl(), dir });
}

interface PopOutOptions {
  preload: string;
  page: string;
  dir: string;
}

export class PopOuts {
  private readonly wins = new Map<BrowserWindow, string>();
  private readonly session: SessionStore<KeptPopOut[]>;
  private quitting = false;

  constructor(private readonly o: PopOutOptions) {
    this.session = new SessionStore(join(o.dir, "popouts.json"), "popouts", () => this.snapshot());
    app.on("before-quit", (e) => {
      if (!e.defaultPrevented) this.quitting = true;
    });
    ipcMain.on("win:pop-out", (_e, thread: unknown) => {
      this.open(typeof thread === "string" ? thread : "");
    });
  }

  hasVisible(): boolean {
    for (const win of this.wins.keys()) {
      if (!win.isDestroyed() && win.isVisible() && !win.isMinimized()) return true;
    }
    return false;
  }

  /** Read-only popout window inventory for Context's Task Manager. */
  inspectPopouts(): readonly { readonly thread: string; readonly webContentsId: number }[] {
    const out: { thread: string; webContentsId: number }[] = [];
    for (const [win, thread] of this.wins) {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        out.push({ thread, webContentsId: win.webContents.id });
      }
    }
    return out;
  }

  /** Focus a popout window by its WebContents ID. */
  focusWebContents(webContentsId: number): boolean {
    for (const win of this.wins.keys()) {
      if (!win.isDestroyed() && !win.webContents.isDestroyed() && win.webContents.id === webContentsId) {
        win.show();
        win.focus();
        return true;
      }
    }
    return false;
  }

  /** Reopen pop-out thread windows that were open before restart. */
  restore(): void {
    const raw = this.session.readRaw();
    if (!Array.isArray(raw)) return;
    const kept = raw.filter(
      (item): item is KeptPopOut =>
        typeof item === "object" && item !== null && typeof (item as KeptPopOut).thread === "string",
    );
    for (const item of kept) this.open(item.thread, item.bounds, !item.focused);
  }

  /** A new window at `thread` ("": glance), up and with the keyboard (or inactive when restoring). */
  open(thread: string, bounds?: Rectangle, inactive = false): void {
    const n = this.wins.size;
    const win = new BrowserWindow({
      ...(bounds ?? { width: WIDTH, height: HEIGHT, ...this.placed(n) }),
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
    this.wins.set(win, thread);
    watchRenderer(win.webContents, `popout:${thread || "glance"}`);
    win.on("closed", () => {
      this.wins.delete(win);
      if (!this.quitting) this.session.flush();
    });
    this.session.watchWindow(win);
    win.once("ready-to-show", () => {
      if (inactive) {
        win.showInactive();
      } else {
        win.show();
        win.focus();
      }
    });
    void win.loadURL(`${this.o.page}#window/${thread}`);
  }

  private snapshot(): KeptPopOut[] {
    const entries: KeptPopOut[] = [];
    for (const [win, thread] of this.wins) {
      if (!win.isDestroyed()) entries.push({ thread, bounds: win.getBounds(), focused: win.isFocused() });
    }
    return entries;
  }

  /** Below and right of the newest one, if there's one. */
  private placed(n: number): { x?: number; y?: number } {
    const last = [...this.wins.keys()].at(-1);
    if (!n || !last || last.isDestroyed()) return {};
    const [x = 0, y = 0] = last.getPosition();
    return { x: x + STEP, y: y + STEP };
  }
}
