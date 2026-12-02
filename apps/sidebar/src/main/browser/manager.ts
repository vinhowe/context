import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, session, type BrowserWindow, type Session } from "electron";
import type { ElectronChromeExtensions } from "electron-chrome-extensions";
import {
  BROWSER_PARTITION,
  type BrowserActionResult,
  type BrowserExtensionLogEntry,
  type BrowserPushes,
  type BrowserStateSnapshot,
  type BrowserViewportLayout,
} from "../../shared/browser-ipc.js";
import type { OverlayRect } from "../../shared/browser-overlay.js";
import { installBrowserDialogs } from "./dialogs.js";
import { BrowserDownloadManager } from "./downloads.js";
import { BrowserExtensionHost } from "./extensions.js";
import { chromeUserAgent, DEFAULT_BROWSER_URL, normalizeBrowserUrl } from "./helpers.js";
import { installDisplayMediaPicker } from "./media.js";
import { BrowserOverlayHost } from "./overlay.js";
import { BrowserPermissionStore } from "./permissions.js";
import { BrowserSessionStore } from "./session-store.js";
import { BrowserTabPool } from "./tabs.js";

export interface BrowserManagerOptions {
  readonly getHostWindow: () => BrowserWindow | null;
  readonly pageUrl: string;
  readonly preload: string;
}

const DEFERRED_BOOT_MS = 350;

export class BrowserManager {
  readonly browserSession: Session;
  readonly downloads: BrowserDownloadManager;
  readonly extensions: BrowserExtensionHost;
  readonly overlays: BrowserOverlayHost;
  readonly permissions: BrowserPermissionStore;

  private readonly pool: BrowserTabPool;
  private readonly sessionStore: BrowserSessionStore;
  private hostWindow: BrowserWindow | null = null;
  private chromeExtensions: ElectronChromeExtensions | null = null;
  private readyPromise: Promise<void> | null = null;
  private bootTimer: ReturnType<typeof setTimeout> | null = null;
  private stopDialogs: (() => void) | null = null;

  constructor(private readonly opts: BrowserManagerOptions) {
    const userDataDir = app.getPath("userData");
    this.browserSession = session.fromPartition(BROWSER_PARTITION);
    this.browserSession.setUserAgent(chromeUserAgent());
    this.permissions = new BrowserPermissionStore(userDataDir);
    this.sessionStore = new BrowserSessionStore(userDataDir);
    this.overlays = this.createOverlayHost();
    this.permissions.installOn(this.browserSession, (prompt) => this.overlays.requestPermission(prompt));
    this.pool = this.createTabPool();
    this.downloads = new BrowserDownloadManager(
      this.browserSession,
      () => this.handleDownloadsChanged(),
      () => this.push("browser:downloads", this.downloads.list()),
    );
    this.extensions = this.createExtensionHost();
    installDisplayMediaPicker(this.browserSession, this.overlays, () => this.pool.captureableTabs());
    this.stopDialogs = installBrowserDialogs({
      getParent: () => this.ensureHost(),
      ownsWebContents: (wc) => wc.session === this.browserSession,
      overlays: this.overlays,
      permissions: this.permissions,
      onCertOverrideChanged: () => this.pushTabs(),
    });
    this.pool.restoreLazy(this.sessionStore.load());
  }

  private createOverlayHost(): BrowserOverlayHost {
    return new BrowserOverlayHost({
      pageUrl: this.opts.pageUrl,
      preload: this.opts.preload,
      getDownloads: () => this.downloads.list(),
      getSiteInfo: () => {
        const url = this.pool.activeUrl();
        return url ? this.permissions.siteInfoFor(url) : null;
      },
      onDownloadAction: (id, action) => this.downloads.act(id, action),
      onClearDownloads: () => this.downloads.clearFinished(),
      onPermissionSet: (origin, perm, decision) => this.permissions.setDecision(origin, perm, decision),
      onCertRevoke: (host) => {
        this.permissions.revokeCertHost(host);
        this.pushTabs();
      },
    });
  }

  private createTabPool(): BrowserTabPool {
    return new BrowserTabPool({
      browserSession: this.browserSession,
      getHost: () => this.ensureHost(),
      getExtensions: () => this.chromeExtensions,
      securityFor: (url) => this.permissions.securityFor(url),
      onTabsChanged: () => this.handleTabsChanged(),
      onTabClosed: (closed) => this.sessionStore.recordClosed(closed),
      onFindResult: (res) => this.push("browser:find-result", res),
      onViewMounted: () => this.overlays.ensureTop(),
    });
  }

  private createExtensionHost(): BrowserExtensionHost {
    return new BrowserExtensionHost(this.browserSession, {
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
      onExtensionsChanged: () => this.push("browser:extensions", this.extensions.listExtensions()),
      onLogAppended: (entry) => this.handleLogAppended(entry),
      onLogsReset: () => this.push("browser:ext-logs", this.extensions.listLogs()),
    });
  }

  /** Deferred-eager extension boot: registers extension rules/SWs right after Context paints. */
  scheduleBoot(): void {
    if (this.readyPromise || this.bootTimer) return;
    this.bootTimer = setTimeout(() => {
      this.bootTimer = null;
      void this.ensureReady();
    }, DEFERRED_BOOT_MS);
    this.bootTimer.unref();
  }

  ensureReady(): Promise<void> {
    if (this.bootTimer) {
      clearTimeout(this.bootTimer);
      this.bootTimer = null;
    }
    this.readyPromise ??= this.extensions.init().then((ext) => {
      this.chromeExtensions = ext;
      this.push("browser:extensions", this.extensions.listExtensions());
      this.push("browser:ext-logs", this.extensions.listLogs());
    });
    return this.readyPromise;
  }

  attachHost(win: BrowserWindow): void {
    if (this.hostWindow === win) return;
    this.hostWindow = win;
    this.pool.attachHost(win);
    this.overlays.attachHost(win);
    this.scheduleBoot();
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
      canReopenClosed: this.sessionStore.canReopenClosed,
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

  async reopenClosedTab(): Promise<number | null> {
    const last = this.sessionStore.popClosed();
    if (!last) return null;
    const id = await this.createTab(last.url, true);
    this.pushTabs();
    return id;
  }

  selectTab(id: number): void {
    this.pool.select(id);
  }
  closeTab(id: number): void {
    this.pool.close(id);
  }
  discardTab(id: number): void {
    this.pool.discard(id);
  }
  setLayout(next: BrowserViewportLayout): void {
    this.pool.setLayout(next);
  }
  captureBackdrop(): Promise<string | null> {
    return this.pool.captureActiveBackdrop();
  }
  openOverlay(kind: "downloads" | "site-info", anchor: OverlayRect): void {
    this.overlays.openAnchored(kind, anchor);
  }
  closeOverlay(): void {
    this.overlays.close();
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
    if (this.bootTimer) clearTimeout(this.bootTimer);
    this.sessionStore.flush();
    this.stopDialogs?.();
    this.stopDialogs = null;
    this.downloads.dispose();
    this.extensions.dispose();
    this.overlays.dispose();
    this.pool.dispose();
  }

  private ensureHost(): BrowserWindow | null {
    const win = this.opts.getHostWindow();
    if (win && !win.isDestroyed()) this.attachHost(win);
    return this.hostWindow && !this.hostWindow.isDestroyed() ? this.hostWindow : null;
  }

  private push<K extends keyof BrowserPushes>(channel: K, payload: BrowserPushes[K]): void {
    const win = this.ensureHost();
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  }

  private handleTabsChanged(): void {
    this.sessionStore.scheduleSave(this.pool.exportSession());
    this.pushTabs();
  }

  private handleDownloadsChanged(): void {
    this.push("browser:downloads", this.downloads.list());
    this.overlays.notifyDownloadsChanged();
  }

  private handleLogAppended(entry: BrowserExtensionLogEntry): void {
    this.push("browser:ext-log-append", entry);
    if (entry.level === "error" || entry.level === "warn")
      this.push("browser:extensions", this.extensions.listExtensions());
  }

  private pushTabs(): void {
    this.push("browser:tabs", {
      tabs: this.pool.summaries(),
      activeTabId: this.pool.activeTabId,
      canReopenClosed: this.sessionStore.canReopenClosed,
    });
  }
}
