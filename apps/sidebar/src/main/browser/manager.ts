import {
  app,
  clipboard,
  powerMonitor,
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
  BrowserViewportLayout,
} from "../../shared/browser-ipc.js";
import { BROWSER_PARTITION, isScopedBrowserPartition } from "../../shared/browser-ipc.js";
import type {
  ChromeImportReport,
  ChromeImportRequest,
  ChromeProfilePreview,
  ChromeProfileSummary,
} from "../../shared/chrome-import.js";
import {
  applyFindInPage,
  attachHostWindowListeners,
  executeBrowserInputAction,
  historyUrlAtOffset,
  savePageWithDialog,
} from "./actions.js";
import { runChromeImport } from "./chrome-import.js";
import { discoverChromeProfiles, previewChromeProfile } from "./chrome-inspect.js";
import { buildHistoryContextMenu, buildTabContextMenu } from "./context-menu.js";
import { isDefaultWebBrowser } from "./default-browser.js";
import { confirmBeforeUnloadTabs, installBrowserDialogs } from "./dialogs.js";
import { BrowserDownloadManager } from "./downloads.js";
import {
  BrowserExtensionHost,
  registerExtensionApiShims,
  registerExtensionBrowserSync,
  registerGoogleAuthUaPreload,
} from "./extensions.js";
import { chromeUserAgent, DEFAULT_BROWSER_URL, normalizeBrowserUrl, sanitizeBrowserRequestHeaders } from "./helpers.js";
import { BrowserHistoryStore } from "./history-store.js";
import { installDisplayMediaPicker } from "./media.js";
import { BrowserOverlayHost } from "./overlay.js";
import { BrowserPermissionStore } from "./permissions.js";
import { BrowserSessionStore } from "./session-store.js";
import { BrowserStatusBubble } from "./status-bubble.js";
import { BrowserTabPool } from "./tabs.js";
import { BrowserZoomStore } from "./zoom-store.js";

export interface BrowserManagerOptions {
  readonly getHostWindow: () => BaseWindow | null;
  readonly getHostWebContents: () => WebContents | null;
  readonly getShellView: () => WebContentsView | null;
  readonly getOverlayView?: () => WebContentsView | null;
  readonly getOverlayWebContents?: () => WebContents | null;
  readonly isOverlayFocused?: () => boolean;
  readonly onBrowserOverlayActive?: (active: boolean, focus: boolean) => void;
  readonly onControlCycle?: (delta: -1 | 1) => void;
  readonly onTogglePin?: () => void;
}

const OVERLAY_PUSH_CHANNELS = new Set<keyof BrowserPushes>([
  "browser:overlay-state",
  "browser:downloads",
  "browser:extensions",
  "browser:tabs",
]);

const DEFERRED_BOOT_MS = 350;

export class BrowserManager {
  readonly browserSession: Session;
  readonly downloads: BrowserDownloadManager;
  readonly extensions: BrowserExtensionHost;
  readonly history: BrowserHistoryStore;
  readonly overlays: BrowserOverlayHost;
  readonly permissions: BrowserPermissionStore;
  readonly pool: BrowserTabPool;

  private readonly userDataDir: string;
  private readonly userAgent: string;
  private readonly sessions = new Map<string, Session>();
  private privateTabUids = new Set<string>();
  private readonly sessionStore: BrowserSessionStore;
  private readonly zoom: BrowserZoomStore;
  private readonly statusBubble = new BrowserStatusBubble();
  private hostWindow: BaseWindow | null = null;
  private stopHostListeners: (() => void) | null = null;
  private stopPowerListeners: (() => void) | null = null;
  private chromeExtensions: ElectronChromeExtensions | null = null;
  private readyPromise: Promise<void> | null = null;
  private bootTimer: ReturnType<typeof setTimeout> | null = null;
  private stopDialogs: (() => void) | null = null;

  constructor(private readonly opts: BrowserManagerOptions) {
    const userDataDir = app.getPath("userData");
    this.userDataDir = userDataDir;
    const userAgent = chromeUserAgent();
    this.userAgent = userAgent;
    this.browserSession = session.fromPartition(BROWSER_PARTITION);
    this.sessions.set(BROWSER_PARTITION, this.browserSession);
    this.browserSession.setUserAgent(userAgent);
    this.browserSession.webRequest.onBeforeSendHeaders((details, callback) => {
      const updated = sanitizeBrowserRequestHeaders(details.requestHeaders, userAgent, details.url);
      callback(updated ? { requestHeaders: updated } : {});
    });
    ElectronChromeExtensions.handleCRXProtocol(this.browserSession);
    registerExtensionApiShims(this.browserSession, userDataDir);
    registerGoogleAuthUaPreload(this.browserSession, userDataDir);
    this.permissions = new BrowserPermissionStore(userDataDir);
    this.history = new BrowserHistoryStore(userDataDir);
    this.zoom = new BrowserZoomStore(userDataDir);
    this.sessionStore = new BrowserSessionStore(userDataDir);
    this.overlays = this.createOverlayHost();
    this.permissions.installOn(this.browserSession, (prompt) => this.overlays.requestPermission(prompt));
    this.pool = this.createTabPool();
    const pushDownloads = () => this.push("browser:downloads", this.downloads.list());
    this.downloads = new BrowserDownloadManager(this.browserSession, pushDownloads, pushDownloads);
    this.extensions = this.createExtensionHost();
    registerExtensionBrowserSync(this.browserSession, userDataDir);
    this.chromeExtensions = this.extensions.chromeExtensions;
    installDisplayMediaPicker(this.browserSession, this.overlays, () => this.pool.captureableTabs());
    this.stopDialogs = installBrowserDialogs({
      getParent: () => this.ensureHost(),
      ownsWebContents: (wc) => {
        for (const sess of this.sessions.values()) {
          if (wc.session === sess) return true;
        }
        return false;
      },
      overlays: this.overlays,
      permissions: this.permissions,
      onCertOverrideChanged: () => this.pushTabs(),
    });
    const onPowerPause = () => this.sendHostCommand("pause-task", false);
    powerMonitor.on("suspend", onPowerPause);
    powerMonitor.on("lock-screen", onPowerPause);
    this.stopPowerListeners = () => {
      powerMonitor.removeListener("suspend", onPowerPause);
      powerMonitor.removeListener("lock-screen", onPowerPause);
    };
    this.pool.restoreLazy(this.sessionStore.load());
  }

  /** Lazily configure an isolated task partition with UA, headers, permissions, downloads, and dialogs (no extensions). */
  private ensureSession(partition: string): Session {
    const key = partition && partition.length > 0 ? partition : BROWSER_PARTITION;
    const existing = this.sessions.get(key);
    if (existing) return existing;
    const sess = session.fromPartition(key);
    this.sessions.set(key, sess);
    const { userAgent, userDataDir } = this;
    sess.setUserAgent(userAgent);
    sess.webRequest.onBeforeSendHeaders((details, callback) => {
      const updated = sanitizeBrowserRequestHeaders(details.requestHeaders, userAgent, details.url);
      callback(updated ? { requestHeaders: updated } : {});
    });
    registerGoogleAuthUaPreload(sess, userDataDir);
    this.permissions.installOn(sess, (prompt) => this.overlays.requestPermission(prompt));
    this.downloads.attachSession(sess);
    installDisplayMediaPicker(sess, this.overlays, () => this.pool.captureableTabs());
    return sess;
  }

  private createOverlayHost(): BrowserOverlayHost {
    return new BrowserOverlayHost({
      getSiteInfo: () => {
        const url = this.pool.activeUrl();
        return url ? this.permissions.siteInfoFor(url) : null;
      },
      onStateChanged: (spec, focusHost) => {
        const active = spec.kind !== "none";
        this.push("browser:overlay-state", spec);
        if (this.opts.onBrowserOverlayActive) {
          this.opts.onBrowserOverlayActive(active, focusHost);
        } else if (focusHost) {
          this.opts.getHostWebContents()?.focus();
        }
        this.statusBubble.setOverlayActive(active);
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
      resolveSession: (partition) => this.ensureSession(partition),
      getHost: () => this.ensureHost(),
      getShellView: () => this.opts.getShellView(),
      getOverlayView: () => this.opts.getOverlayView?.() ?? null,
      isOverlayFocused: () => this.opts.isOverlayFocused?.() ?? false,
      getExtensions: () => this.chromeExtensions,
      securityFor: (url) => this.permissions.securityFor(url),
      onTabsChanged: () => this.handleTabsChanged(),
      onTabEvent: (event) => this.push("browser:tab-event", event),
      onTabClosed: (closed) => this.sessionStore.recordClosed(closed),
      shouldRecordVisit: (tab) => !this.privateTabUids.has(tab.uid),
      shouldRecordClosed: (tab) => !this.privateTabUids.has(tab.uid),
      onFindResult: (res) => this.push("browser:find-result", res),
      onSaveUrlAs: (wc, url) => {
        this.downloads.requestSaveAs(url);
        wc.downloadURL(url);
      },
      onInputAction: (action) => executeBrowserInputAction(action, this),
      onVisit: (url, title, titleOnly) => {
        if (titleOnly) this.history.updateTitle(url, title);
        else this.history.recordVisit(url, title);
      },
      onTargetUrl: (url) => this.statusBubble.setUrl(url),
      zoom: this.zoom,
    });
  }

  private createExtensionHost(): BrowserExtensionHost {
    return new BrowserExtensionHost(this.browserSession, {
      getHostWindow: () => this.opts.getHostWindow(),
      createTab: (url, active) => {
        const win = this.ensureHost();
        if (!win) throw new Error("Context window unavailable");
        const created = this.pool.create(win, url, active);
        return [created.wc, win];
      },
      selectTab: (wc) => this.pool.selectFromExtension(wc.id),
      removeTab: (wc) => this.pool.closeFromExtension(wc.id),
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
    this.stopHostListeners?.();
    this.stopHostListeners = null;
  }

  attachHost(win: BaseWindow): void {
    if (this.hostWindow === win) return;
    this.detachHostListeners();
    this.hostWindow = win;
    this.pool.attachHost(win);
    this.statusBubble.attachHost(win);
    this.scheduleBoot();
    this.stopHostListeners = attachHostWindowListeners(win, {
      isVisible: () => this.pool.visible,
      getActiveWc: () => this.pool.activeWebContents(),
      onHideBubble: () => this.statusBubble.hide(),
      onClosed: () => {
        if (this.hostWindow !== win) return;
        this.detachHostListeners();
        this.hostWindow = null;
        this.pool.detachHost(win);
        this.statusBubble.detachHost(win);
      },
    });
  }

  setLayout(layout: BrowserViewportLayout): void {
    if (layout.visible) this.ensureHost();
    this.pool.setLayout(layout);
    this.statusBubble.setLayout(layout);
  }

  snapshot(): BrowserStateSnapshot {
    return {
      tabs: this.pool.summaries(),
      activeTabUid: this.pool.activeTabUid,
      canReopenClosed: this.sessionStore.canReopenClosed,
      downloads: this.downloads.list(),
      extensions: this.extensions.listExtensions(),
      extensionLogs: this.extensions.listLogs(),
      versions: { electron: process.versions.electron, chrome: process.versions.chrome },
      partition: BROWSER_PARTITION,
      isDefaultBrowser: isDefaultWebBrowser(),
    };
  }

  async createTab(
    url = DEFAULT_BROWSER_URL,
    active = true,
    emitEvent = true,
    partition = BROWSER_PARTITION,
  ): Promise<string | null> {
    if (partition === BROWSER_PARTITION) await this.ensureReady();
    const win = this.ensureHost();
    if (!win) return null;
    return this.pool.create(win, url, active, emitEvent, partition).uid;
  }

  setTabPartition(uids: readonly string[], partition: string): void {
    this.pool.setTabPartition(uids, partition);
  }

  setPrivateTabUids(uids: readonly string[]): void {
    this.privateTabUids = new Set(uids);
  }

  async clearPartitionData(partition: string): Promise<BrowserActionResult> {
    if (!isScopedBrowserPartition(partition)) {
      return { ok: false, error: "Cannot clear the shared browser session from here" };
    }
    const sess = this.ensureSession(partition);
    await sess.clearStorageData();
    await sess.clearCache();
    return { ok: true };
  }

  async reopenClosedTab(): Promise<string | null> {
    const last = this.sessionStore.popClosed();
    if (!last) return null;
    const uid = await this.createTab(last.url, true, true, last.partition ?? BROWSER_PARTITION);
    this.pushTabs();
    return uid;
  }

  navigate(input: string): void {
    const wc = this.pool.activeWebContents();
    if (!wc) {
      void this.createTab(input, true).catch(() => undefined);
      return;
    }
    void wc.loadURL(normalizeBrowserUrl(input)).catch(() => undefined);
  }

  findInPage(text: string, forward: boolean, findNext: boolean): void {
    applyFindInPage(this.pool.activeWebContents(), text, { forward, findNext }, () => {
      this.push("browser:find-result", { activeMatchOrdinal: 0, matches: 0 });
    });
  }

  stopFindInPage(action: "clearSelection" | "keepSelection" | "activateSelection" = "activateSelection"): void {
    this.pool.activeWebContents()?.stopFindInPage(action);
    this.push("browser:find-result", { activeMatchOrdinal: 0, matches: 0 });
  }

  toggleActivePinIfVisible(): void {
    if (!this.pool.visible || this.pool.activeTabUid === null) return;
    this.pool.togglePin(this.pool.activeTabUid);
  }

  saveActivePageIfVisible(): void {
    if (!this.pool.visible) return;
    void savePageWithDialog(this.ensureHost(), this.pool.activeWebContents());
  }

  printActivePageIfVisible(): void {
    if (!this.pool.visible) return;
    this.pool.activeWebContents()?.print();
  }

  async copyActiveUrl(): Promise<boolean> {
    const url = this.pool.activeUrl();
    if (!url) return false;
    await clipboard.writeText(url);
    this.sendHostCommand("url-copied", false);
    return true;
  }

  async duplicateTab(uid: string): Promise<string | null> {
    const target = this.pool.tabContextTarget(uid);
    return target ? this.createTab(target.url, true, true, this.pool.partitionOf(uid)) : null;
  }

  showTabMenu(uid: string): void {
    const host = this.ensureHost();
    const target = this.pool.tabContextTarget(uid);
    if (!host || !target) return;
    buildTabContextMenu(target, this.pool.count, {
      reload: () => this.pool.reloadTab(uid),
      duplicate: () => void this.duplicateTab(uid),
      togglePin: () => this.pool.togglePin(uid),
      resetPinnedUrl: () => this.pool.resetPinnedUrl(uid),
      toggleMute: () => this.pool.toggleMute(uid),
      discard: () => this.pool.discard(uid),
      close: () => this.pool.close(uid),
      closeOthers: () => this.pool.closeOthers(uid),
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

  dispose(): void {
    if (this.bootTimer) {
      clearTimeout(this.bootTimer);
      this.bootTimer = null;
    }
    this.detachHostListeners();
    this.stopPowerListeners?.();
    this.stopPowerListeners = null;
    this.hostWindow = null;
    this.sessionStore.flush();
    this.history.flush();
    this.stopDialogs?.();
    this.stopDialogs = null;
    this.downloads.dispose();
    this.extensions.dispose();
    this.overlays.dispose();
    this.statusBubble.dispose();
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
    if (OVERLAY_PUSH_CHANNELS.has(channel)) {
      const overlayWc = this.opts.getOverlayWebContents?.();
      if (overlayWc && !overlayWc.isDestroyed()) overlayWc.send(channel, payload);
    }
  }

  private handleTabsChanged(): void {
    this.sessionStore.scheduleSave(this.pool.exportSession());
    this.pushTabs();
  }

  private handleLogAppended(entry: BrowserExtensionLogEntry): void {
    this.push("browser:ext-log-append", entry);
    if (entry.level === "error" || entry.level === "warn")
      this.push("browser:extensions", this.extensions.listExtensions());
  }

  private pushTabs(): void {
    this.push("browser:tabs", {
      tabs: this.pool.summaries(),
      activeTabUid: this.pool.activeTabUid,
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

  onControlCycle = (delta: -1 | 1): void => {
    this.opts.onControlCycle?.(delta);
  };

  openHistory(): void {
    this.ensureHost();
    this.overlays.openHistory();
  }

  openNavOffset(offset: -1 | 0 | 1): Promise<string | null> {
    const url = historyUrlAtOffset(this.pool.activeWebContents(), offset);
    return url ? this.createTab(url, true) : Promise.resolve(null);
  }

  viewSource(): void {
    const url = this.pool.activeUrl();
    if (url && (url.startsWith("http://") || url.startsWith("https://"))) {
      void this.createTab(`view-source:${url}`, true);
    }
  }

  listChromeProfiles(): ChromeProfileSummary[] {
    return discoverChromeProfiles();
  }

  previewChromeProfile(profileId: string): ChromeProfilePreview | null {
    const installedIds = new Set(this.extensions.listExtensions().map((e) => e.id));
    return previewChromeProfile(profileId, installedIds);
  }

  importFromChrome(req: ChromeImportRequest): Promise<ChromeImportReport> {
    return runChromeImport(req, {
      userDataDir: this.userDataDir,
      browserSession: this.browserSession,
      permissions: this.permissions,
      history: this.history,
      importBookmarkTabs: (items, mode) => this.pool.importBookmarks(items, mode),
      onExtensionsChanged: () => this.push("browser:extensions", this.extensions.listExtensions()),
    });
  }

  openChromeImport(): void {
    this.ensureHost();
    this.overlays.openChromeImport();
  }

  hasLiveTabs(): boolean {
    return this.pool.hasLiveTabs();
  }

  async confirmUnloadForExit(action: "quit" | "restart"): Promise<boolean> {
    const blocking = await this.pool.findTabsBlockingUnload();
    if (blocking.length === 0) return true;
    return confirmBeforeUnloadTabs(this.ensureHost(), blocking, action);
  }
}
