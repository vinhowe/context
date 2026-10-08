// The pedal box: a pedal opens it over the sidebar's display (and pressed again closes it), the screen darkened behind
// it, and it takes the keyboard (a panel, so it can without pulling you across Spaces). What's
// typed or picked goes to the page, which records it (pedals.ts there); then the keyboard goes
// back to the app you were in.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow, ipcMain, type Display } from "electron";
import type { Span } from "$shared/attention";
import type { BoxAnswer, BoxPreview, BoxShow } from "$shared/ipc";
import { boxPage } from "./boxpage.js";
import type { BoxKind } from "./pedals.js";

const isSpans = (v: unknown): v is Span[] =>
  Array.isArray(v) &&
  v.every(
    (s) =>
      typeof s === "object" && s !== null && typeof (s as Span).from === "number" && typeof (s as Span).to === "number",
  );

/** A box asked for (by a pedal) counts as open this long before it's shown. */
const ASKED_MS = 1500;

/** Inter, the sidebar's typeface, from its built page, as a data URL ("": not built yet). */
function interFont(): string {
  const dir = join(app.getAppPath(), "out", "renderer", "assets");
  const file = existsSync(dir)
    ? readdirSync(dir).find((f) => /^inter-latin-wght-normal-.*\.woff2$/.test(f))
    : undefined;
  return file ? `data:font/woff2;base64,${readFileSync(join(dir, file)).toString("base64")}` : "";
}

export class PedalBox {
  private win: BrowserWindow | null = null;
  private open: BoxShow | null = null;
  /** A pedal asked for this box, and the page hasn't opened it yet. */
  private asked: { kind: BoxKind; at: number } | null = null;

  constructor(
    private readonly o: {
      preloadDir: string;
      display: () => Display;
      answer: (a: BoxAnswer) => void;
      /** A task's preview, for the picker: its shots and windows over its stretches. */
      preview: (spans: Span[]) => BoxPreview;
      /** The box opened (true) or closed: its moments don't count (no shots, no time). */
      held: (on: boolean) => void;
      /** Give the keyboard back to the app you were in. */
      yieldKey: () => void;
    },
  ) {
    ipcMain.on("box:answer", (_e, value: unknown) => {
      this.close(typeof value === "string" ? value : null);
    });
    ipcMain.on("box:create", (_e, text: unknown) => {
      this.close(null);
      if (typeof text === "string" && text.trim()) this.o.answer({ kind: "create", text: text.trim() });
    });
    ipcMain.handle("box:preview", (_e, spans: unknown) => (isSpans(spans) ? this.o.preview(spans) : null));
  }

  /** A pedal asked for this box: it counts as open until it is (or it's closed first). */
  expect(kind: BoxKind): void {
    this.asked = { kind, at: performance.now() };
  }

  /** Which box is open, or asked for and on its way. */
  kind(): BoxKind | null {
    if (this.open) return this.open.kind;
    return this.asked && performance.now() - this.asked.at < ASKED_MS ? this.asked.kind : null;
  }

  /** Closed by a pedal: nothing chosen. One that was asked for and is on its way isn't shown. */
  dismiss(): void {
    this.asked = null;
    if (this.open) this.close(null);
  }

  show(what: BoxShow): void {
    if (this.asked?.kind !== what.kind) return; // closed before it came, or not a pedal's
    this.asked = null;
    this.open = what;
    this.o.held(true);
    const win = this.window();
    win.setBounds(this.o.display().workArea);
    const { bounds, workArea } = this.o.display();
    // Shots are placed by the display; the window is its work area.
    const origin = { x: bounds.x - workArea.x, y: bounds.y - workArea.y };
    const send = () => win.webContents.send("box:show", what, origin);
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
    this.o.held(false);
    this.o.yieldKey();
    if (!was || !value) return;
    this.o.answer(was.kind === "name" ? { kind: "name", task: was.task, text: value } : { kind: "pick", task: value });
  }

  private window(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win;
    const win = new BrowserWindow({
      ...this.o.display().workArea,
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
    win.setContentProtection(true); // never in a screenshot (shots.ts), nor shared
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    win.on("blur", () => {
      if (this.open) this.close(null);
    });
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(boxPage(interFont()))}`);
    this.win = win;
    return win;
  }
}
