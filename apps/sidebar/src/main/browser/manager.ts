import {
  app,
  clipboard,
  session,
  type BaseWindow,
  type Session,
  type WebContents,
  type WebContentsView,
} from "electron";
import { ElectronChromeExtensions } from "electron-chrome-extensions";
import type {
  BrowserActionResult,
  BrowserExtensionLogEntry,
  BrowserHostCommand,
  BrowserPushes,
  BrowserStateSnapshot,
} from "../../shared/browser-ipc.js";
import { BROWSER_PARTITION } from "../../shared/browser-ipc.js";
import {
  applyFindInPage,
  applyNavAction,
  applySwipeNavigation,
  executeBrowserInputAction,
  savePageWithDialog,
  savePdfToDownloads,
} from "./actions.js";
import { buildHistoryContextMenu, buildTabContextMenu } from "./context-menu.js";
import { installBrowserDialogs } from "./dialogs.js";
import { BrowserDownloadManager } from "./downloads.js";
import { BrowserExtensionHost } from "./extensions.js";
import { chromeUserAgent, DEFAULT_BROWSER_URL, normalizeBrowserUrl } from "./helpers.js";
import { installDisplayMediaPicker } from "./media.js";
import { BrowserOverlayHost } from "./overlay.js";
import { BrowserPermissionStore } from "./permissions.js";
import { BrowserSessionStore } from "./session-store.js";
import type { BrowserInputAction } from "./shortcuts.js";
import { BrowserTabPool } from "./tabs.js";

export interface BrowserManagerOptions {
  readonly getHostWindow: () => BaseWindow | null;
  readonly getHostWebContents: () => WebContents | null;
  readonly getShellView: () => WebContentsView | null;
  readonly onTogglePin?: () => void;
}

const DEFERRED_BOOT_MS = 350;

export class BrowserManager {
  readonly browserSession: Session;
  readonly downloads: BrowserDownloadManager;
  readonly extensions: BrowserExtensionHost;
  readonly overlays: BrowserOverlayHost;
  readonly permissions: BrowserPermissionStore;
  readonly pool: BrowserTabPool;

  private readonly sessionStore: BrowserSessionStore;
  private hostWindow: BaseWindow | null = null;
  private hostListeners: {
    win: BaseWindow;
    onSwipe: (_e: Electron.Event, dir: string) => void;
    onClosed: () => void;
  } | null = null;
  private chromeExtensions: ElectronChromeExtensions | null = null;
  private readyPromise: Promise<void> | null = null;
  private bootTimer: ReturnType<typeof setTimeout> | null = null;
  private stopDialogs: (() => void) | null = null;

  constructor(private readonly opts: BrowserManagerOptions) {
    const userDataDir = app.getPath("userData");
    this.browserSession = session.fromPartition(BROWSER_PARTITION);
    this.browserSession.setUserAgent(chromeUserAgent());
    ElectronChromeExtensions.handleCRXProtocol(this.browserSession);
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
    this.chromeExtensions = this.extensions.chromeExtensions;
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
      getSiteInfo: () => {
        const url = this.pool.activeUrl();
        return url ? this.permissions.siteInfoFor(url) : null;
      },
      onStateChanged: (spec, focusHost) => {
        if (focusHost) this.opts.getHostWebContents()?.focus();
        this.push("browser:overlay-state", spec);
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
      getShellView: () => this.opts.getShellView(),
      getExtensions: () => this.chromeExtensions,
      securityFor: (url) => this.permissions.securityFor(url),
      onTabsChanged: () => this.handleTabsChanged(),
      onTabClosed: (closed) => this.sessionStore.recordClosed(closed),
      onFindResult: (res) => this.push("browser:find-result", res),
      onSaveUrlAs: (wc, url) => {
        this.downloads.requestSaveAs(url);
        wc.downloadURL(url);
      },
      onSavePage: () => void this.saveActivePage(),
      onPrintPage: () => this.printActive(),
      onInputAction: (action) => this.handleInputAction(action),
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
    this.readyPromise ??= this.extensions
      .init()
      .then(() => {
        this.push("browser:extensions", this.extensions.listExtensions());
        this.push("browser:ext-logs", this.extensions.listLogs());
      })
      .catch((err: unknown) => {
        this.readyPromise = null;
        throw err;
      });
    return this.readyPromise;
  }

  private detachHostListeners(): void {
    if (!this.hostListeners) return;
    const { win, onSwipe, onClosed } = this.hostListeners;
    this.hostListeners = null;
    if (!win.isDestroyed()) {
      win.removeListener("swipe", onSwipe);
      win.removeListener("closed", onClosed);
    }
  }

  attachHost(win: BaseWindow): void {
    if (this.hostWindow === win) return;
    this.detachHostListeners();
    this.hostWindow = win;
    this.pool.attachHost(win);
    this.scheduleBoot();
    const onSwipe = (_e: Electron.Event, direction: string): void => {
      if (this.pool.visible) applySwipeNavigation(this.pool.activeWebContents(), direction);
    };
    const onClosed = (): void => {
      if (this.hostWindow === win) {
        this.detachHostListeners();
        this.hostWindow = null;
        this.pool.detachHost(win);
      }
    };
    this.hostListeners = { win, onSwipe, onClosed };
    win.on("swipe", onSwipe);
    win.on("closed", onClosed);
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

  stepTab(delta: -1 | 1): void {
    this.pool.step(delta);
  }
  jumpTab(index: number): void {
    this.pool.jumpToIndex(index);
  }
  setZoom(delta: "in" | "out" | "reset"): void {
    this.pool.setZoom(delta);
  }

  navigate(input: string): void {
    const wc = this.pool.activeWebContents();
    if (!wc) {
      void this.createTab(input, true).catch(() => undefined);
      return;
    }
    void wc.loadURL(normalizeBrowserUrl(input)).catch(() => undefined);
  }

  navAction(action: "back" | "forward" | "reload" | "reload-hard" | "stop"): void {
    applyNavAction(this.pool.activeWebContents(), action);
  }

  findInPage(text: string, forward: boolean, findNext: boolean): void {
    applyFindInPage(this.pool.activeWebContents(), text, { forward, findNext }, () => {
      this.push("browser:find-result", { activeMatchOrdinal: 0, matches: 0 });
    });
  }

  stopFindInPage(): void {
    this.pool.activeWebContents()?.stopFindInPage("clearSelection");
    this.push("browser:find-result", { activeMatchOrdinal: 0, matches: 0 });
  }

  printActive(): void {
    this.pool.activeWebContents()?.print();
  }

  async copyActiveUrl(): Promise<boolean> {
    const url = this.pool.activeUrl();
    if (!url) return false;
    await clipboard.writeText(url);
    this.sendHostCommand("url-copied", false);
    return true;
  }

  async duplicateTab(id: number): Promise<number | null> {
    const target = this.pool.tabContextTarget(id);
    return target ? this.createTab(target.url, true) : null;
  }

  showTabMenu(id: number): void {
    const host = this.ensureHost();
    const target = this.pool.tabContextTarget(id);
    if (!host || !target) return;
    buildTabContextMenu(target, this.pool.count, {
      reload: () => this.pool.reloadTab(id),
      duplicate: () => void this.duplicateTab(id),
      toggleMute: () => this.pool.toggleMute(id),
      discard: () => this.pool.discard(id),
      close: () => this.pool.close(id),
      closeOthers: () => this.pool.closeOthers(id),
    }).popup({ window: host });
  }

  showHistoryMenu(direction: "back" | "forward"): void {
    const host = this.ensureHost();
    const wc = this.pool.activeWebContents();
    if (!host || !wc) return;
    buildHistoryContextMenu(wc, direction)?.popup({ window: host });
  }

  async selectionText(): Promise<string> {
    const wc = this.pool.activeWebContents();
    if (!wc) return "";
    try {
      const text: unknown = await wc.executeJavaScript("window.getSelection()?.toString() ?? ''", true);
      return typeof text === "string" ? text.trim() : "";
    } catch {
      return "";
    }
  }

  saveActivePage(): Promise<BrowserActionResult> {
    return savePageWithDialog(this.ensureHost(), this.pool.activeWebContents());
  }

  saveActivePdf(): Promise<BrowserActionResult> {
    return savePdfToDownloads(this.pool.activeWebContents(), this.downloads);
  }

  toggleDevTools(): void {
    this.pool.toggleDevTools();
  }

  dispose(): void {
    if (this.bootTimer) {
      clearTimeout(this.bootTimer);
      this.bootTimer = null;
    }
    this.detachHostListeners();
    this.hostWindow = null;
    this.sessionStore.flush();
    this.stopDialogs?.();
    this.stopDialogs = null;
    this.downloads.dispose();
    this.extensions.dispose();
    this.overlays.dispose();
    this.pool.dispose();
  }

  ensureHost(): BaseWindow | null {
    const win = this.opts.getHostWindow();
    if (win && !win.isDestroyed()) this.attachHost(win);
    return this.hostWindow && !this.hostWindow.isDestroyed() ? this.hostWindow : null;
  }

  private push<K extends keyof BrowserPushes>(channel: K, payload: BrowserPushes[K]): void {
    this.ensureHost();
    const wc = this.opts.getHostWebContents();
    if (wc && !wc.isDestroyed()) wc.send(channel, payload);
  }

  private handleTabsChanged(): void {
    this.sessionStore.scheduleSave(this.pool.exportSession());
    this.pushTabs();
  }

  private handleDownloadsChanged(): void {
    this.push("browser:downloads", this.downloads.list());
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

  sendHostCommand(command: BrowserHostCommand, focusHost: boolean): void {
    this.ensureHost();
    const wc = this.opts.getHostWebContents();
    if (!wc || wc.isDestroyed()) return;
    if (focusHost) wc.focus();
    wc.send("browser:host-command", command);
  }

  togglePin(): void {
    this.opts.onTogglePin?.();
  }

  closeActiveTab(): void {
    if (this.pool.activeTabId !== null) this.pool.close(this.pool.activeTabId);
  }

  private handleInputAction(action: BrowserInputAction): void {
    executeBrowserInputAction(action, this);
  }
}
