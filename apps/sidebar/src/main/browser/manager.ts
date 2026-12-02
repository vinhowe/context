import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, session, type BrowserWindow, type Session } from "electron";
import type { ElectronChromeExtensions } from "electron-chrome-extensions";
import {
  BROWSER_PARTITION,
  type BrowserActionResult,
  type BrowserStateSnapshot,
  type BrowserViewportLayout,
} from "../../shared/browser-ipc.js";
import { installBrowserDialogs } from "./dialogs.js";
import { BrowserDownloadManager } from "./downloads.js";
import { BrowserExtensionHost } from "./extensions.js";
import { chromeUserAgent, DEFAULT_BROWSER_URL, installBrowserPermissions, normalizeBrowserUrl } from "./helpers.js";
import { installDisplayMediaPicker } from "./media.js";
import { BrowserTabPool } from "./tabs.js";

export class BrowserManager {
  readonly browserSession: Session;
  readonly downloads: BrowserDownloadManager;
  readonly extensions: BrowserExtensionHost;

  private readonly pool: BrowserTabPool;
  private hostWindow: BrowserWindow | null = null;
  private chromeExtensions: ElectronChromeExtensions | null = null;
  private readyPromise: Promise<void> | null = null;

  constructor(private readonly getHostWindow: () => BrowserWindow | null) {
    this.browserSession = session.fromPartition(BROWSER_PARTITION);
    this.browserSession.setUserAgent(chromeUserAgent());
    installBrowserPermissions(this.browserSession);
    this.pool = new BrowserTabPool({
      browserSession: this.browserSession,
      getHost: () => this.ensureHost(),
      getExtensions: () => this.chromeExtensions,
      onChanged: () => this.pushState(),
      onFindResult: (res) => this.push("browser:find-result", res),
    });
    this.downloads = new BrowserDownloadManager(
      this.browserSession,
      () => this.pushState(),
      () => this.push("browser:downloads-open", true),
    );
    this.extensions = new BrowserExtensionHost(this.browserSession, {
      createTab: (url, active) => {
        const win = this.ensureHost();
        if (!win) throw new Error("Context window unavailable");
        const created = this.pool.create(win, url, active);
        return [created.wc, win];
      },
      selectTab: (wc) => {
        if (this.pool.has(wc.id)) this.pool.select(wc.id);
      },
      removeTab: (wc) => {
        if (this.pool.has(wc.id)) this.pool.close(wc.id);
      },
      onChanged: () => this.pushState(),
    });
    installDisplayMediaPicker(
      this.browserSession,
      () => this.ensureHost(),
      () => this.pool.captureableTabs(),
    );
    installBrowserDialogs(
      () => this.ensureHost(),
      (wc) => wc.session === this.browserSession,
    );
  }

  ensureReady(): Promise<void> {
    this.readyPromise ??= this.extensions.init().then((ext) => {
      this.chromeExtensions = ext;
      this.pushState();
    });
    return this.readyPromise;
  }

  attachHost(win: BrowserWindow): void {
    if (this.hostWindow === win) return;
    this.hostWindow = win;
    this.pool.attachHost(win);
    win.on("swipe", (_e, direction) => {
      if (!this.pool.visible) return;
      const wc = this.pool.activeWebContents();
      if (!wc) return;
      if (direction === "left" && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
      if (direction === "right" && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
    });
    win.on("closed", () => {
      if (this.hostWindow === win) {
        this.hostWindow = null;
        this.pool.detachHost(win);
      }
    });
  }

  snapshot(): BrowserStateSnapshot {
    return {
      tabs: this.pool.summaries(),
      activeTabId: this.pool.activeTabId,
      downloads: this.downloads.list(),
      extensions: this.extensions.listExtensions(),
      extensionLogs: this.extensions.listLogs(),
      versions: { electron: process.versions.electron, chrome: process.versions.chrome },
      partition: BROWSER_PARTITION,
    };
  }

  async createTab(url = DEFAULT_BROWSER_URL, active = true): Promise<number | null> {
    await this.ensureReady();
    const win = this.ensureHost();
    if (!win) return null;
    return this.pool.create(win, url, active).id;
  }

  selectTab(id: number): void {
    this.pool.select(id);
  }

  closeTab(id: number): void {
    this.pool.close(id);
  }

  setLayout(next: BrowserViewportLayout): void {
    this.pool.setLayout(next);
  }

  navigate(input: string): void {
    const wc = this.pool.activeWebContents();
    if (!wc) {
      void this.createTab(input, true);
      return;
    }
    void wc.loadURL(normalizeBrowserUrl(input));
  }

  navAction(action: "back" | "forward" | "reload" | "stop"): void {
    const wc = this.pool.activeWebContents();
    if (!wc) return;
    if (action === "back") wc.navigationHistory.goBack();
    else if (action === "forward") wc.navigationHistory.goForward();
    else if (action === "reload") wc.reload();
    else wc.stop();
  }

  setZoom(delta: "in" | "out" | "reset"): void {
    this.pool.setZoom(delta);
  }

  findInPage(text: string, forward: boolean, findNext: boolean): void {
    const wc = this.pool.activeWebContents();
    if (!wc) return;
    if (!text) {
      wc.stopFindInPage("clearSelection");
      this.push("browser:find-result", { activeMatchOrdinal: 0, matches: 0 });
      return;
    }
    wc.findInPage(text, { forward, findNext });
  }

  stopFindInPage(): void {
    this.pool.activeWebContents()?.stopFindInPage("clearSelection");
    this.push("browser:find-result", { activeMatchOrdinal: 0, matches: 0 });
  }

  printActive(): void {
    this.pool.activeWebContents()?.print();
  }

  async saveActivePdf(): Promise<BrowserActionResult> {
    const wc = this.pool.activeWebContents();
    if (!wc) return { ok: false, error: "No active browser tab" };
    try {
      const data = await wc.printToPDF({});
      const filename = `page-${Date.now()}.pdf`;
      const filePath = join(app.getPath("downloads"), filename);
      writeFileSync(filePath, data);
      this.downloads.registerSynthetic(filename, filePath, data.length);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  toggleDevTools(): void {
    const wc = this.pool.activeWebContents();
    if (!wc) return;
    if (wc.isDevToolsOpened()) wc.closeDevTools();
    else wc.openDevTools({ mode: "detach" });
  }

  dispose(): void {
    this.pool.dispose();
  }

  private ensureHost(): BrowserWindow | null {
    const win = this.getHostWindow();
    if (win && !win.isDestroyed()) this.attachHost(win);
    return this.hostWindow && !this.hostWindow.isDestroyed() ? this.hostWindow : null;
  }

  private push(channel: string, payload: unknown): void {
    const win = this.ensureHost();
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  }

  private pushState(): void {
    this.push("browser:state", this.snapshot());
  }
}
