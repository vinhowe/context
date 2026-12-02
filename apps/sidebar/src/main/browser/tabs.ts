import { WebContentsView, type BrowserWindow, type HandlerDetails, type Session, type WebContents } from "electron";
import type { ElectronChromeExtensions } from "electron-chrome-extensions";
import type { BrowserFindResult, BrowserTabSummary, BrowserViewportLayout } from "../../shared/browser-ipc.js";
import { confirmExternalOpen, isExternalUrl, wireBeforeUnload } from "./dialogs.js";
import { buildContextMenu, isPopupWindow, nextZoom, normalizeBrowserUrl } from "./helpers.js";
import type { CaptureTab } from "./media.js";

interface ManagedTab {
  readonly id: number;
  readonly view: WebContentsView;
  readonly wc: WebContents;
  favicon: string;
}

export interface TabPoolDeps {
  readonly browserSession: Session;
  readonly getHost: () => BrowserWindow | null;
  readonly getExtensions: () => ElectronChromeExtensions | null;
  readonly onChanged: () => void;
  readonly onFindResult: (res: BrowserFindResult) => void;
}

export class BrowserTabPool {
  private readonly tabs = new Map<number, ManagedTab>();
  private attachedView: WebContentsView | null = null;
  private hostWindow: BrowserWindow | null = null;
  private activeId: number | null = null;
  private layout: BrowserViewportLayout = { x: 0, y: 0, width: 0, height: 0, visible: false };
  private htmlFullscreen = false;

  constructor(private readonly deps: TabPoolDeps) {}

  get activeTabId(): number | null {
    return this.activeId;
  }

  get visible(): boolean {
    return this.layout.visible;
  }

  attachHost(win: BrowserWindow): void {
    if (this.hostWindow === win) return;
    this.hostWindow = win;
    this.attachedView = null;
    this.syncMountedView();
  }

  detachHost(win: BrowserWindow): void {
    if (this.hostWindow !== win) return;
    this.hostWindow = null;
    this.attachedView = null;
  }

  has(id: number): boolean {
    return this.tabs.has(id);
  }

  activeWebContents(): WebContents | null {
    if (this.activeId === null) return null;
    const tab = this.tabs.get(this.activeId);
    return tab && !tab.wc.isDestroyed() ? tab.wc : null;
  }

  create(win: BrowserWindow, url: string, active: boolean): { id: number; wc: WebContents } {
    this.attachHost(win);
    const view = new WebContentsView({
      webPreferences: {
        session: this.deps.browserSession,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    const wc = view.webContents;
    const tab: ManagedTab = { id: wc.id, view, wc, favicon: "" };
    this.tabs.set(tab.id, tab);
    this.wireTabEvents(tab);
    this.deps.getExtensions()?.addTab(wc, win);
    if (active || this.activeId === null) {
      this.activeId = tab.id;
      this.deps.getExtensions()?.selectTab(wc);
    }
    void wc.loadURL(normalizeBrowserUrl(url));
    this.syncMountedView();
    this.deps.onChanged();
    return { id: tab.id, wc };
  }

  select(id: number): void {
    const next = this.tabs.get(id);
    if (!next || next.wc.isDestroyed()) return;
    this.activeId = id;
    this.deps.getExtensions()?.selectTab(next.wc);
    this.syncMountedView();
    this.deps.onChanged();
  }

  close(id: number): void {
    const tab = this.tabs.get(id);
    if (!tab) return;
    const ids = [...this.tabs.keys()];
    const idx = ids.indexOf(id);
    this.tabs.delete(id);
    if (this.attachedView === tab.view) this.detachCurrentView();
    if (!tab.wc.isDestroyed()) {
      this.deps.getExtensions()?.removeTab(tab.wc);
      tab.wc.close();
    }
    if (this.activeId === id) {
      this.activeId = null;
      const fallback = ids[idx + 1] ?? ids[idx - 1];
      if (fallback !== undefined) this.select(fallback);
    }
    this.deps.onChanged();
  }

  setLayout(next: BrowserViewportLayout): void {
    this.layout = next;
    this.syncMountedView();
  }

  setZoom(delta: "in" | "out" | "reset"): void {
    const wc = this.activeWebContents();
    if (!wc) return;
    wc.setZoomFactor(nextZoom(wc.getZoomFactor(), delta));
    this.deps.onChanged();
  }

  captureableTabs(): CaptureTab[] {
    const out: CaptureTab[] = [];
    for (const tab of this.tabs.values()) {
      if (tab.wc.isDestroyed()) continue;
      out.push({ id: tab.id, title: tab.wc.getTitle() || tab.wc.getURL() || "Tab", url: tab.wc.getURL(), wc: tab.wc });
    }
    return out;
  }

  summaries(): BrowserTabSummary[] {
    const out: BrowserTabSummary[] = [];
    for (const tab of this.tabs.values()) {
      const wc = tab.wc;
      if (wc.isDestroyed()) continue;
      out.push({
        id: tab.id,
        title: wc.getTitle() || wc.getURL() || "New Tab",
        url: wc.getURL(),
        loading: wc.isLoading(),
        canGoBack: wc.navigationHistory.canGoBack(),
        canGoForward: wc.navigationHistory.canGoForward(),
        zoom: Math.round(wc.getZoomFactor() * 100),
        favicon: tab.favicon,
      });
    }
    return out;
  }

  dispose(): void {
    this.detachCurrentView();
    for (const tab of this.tabs.values()) {
      if (!tab.wc.isDestroyed()) tab.wc.close();
    }
    this.tabs.clear();
  }

  private wireTabEvents(tab: ManagedTab): void {
    const wc = tab.wc;
    const notify = () => this.deps.onChanged();
    void wc.setVisualZoomLevelLimits(1, 5);
    wireBeforeUnload(this.deps.getHost, wc);
    wc.on("did-start-loading", notify);
    wc.on("did-stop-loading", notify);
    wc.on("page-title-updated", notify);
    wc.on("did-navigate", notify);
    wc.on("did-navigate-in-page", notify);
    wc.on("page-favicon-updated", (_e, favicons) => {
      tab.favicon = favicons[0] ?? "";
      this.deps.onChanged();
    });
    wc.on("found-in-page", (_e, res) => {
      this.deps.onFindResult({ activeMatchOrdinal: res.activeMatchOrdinal, matches: res.matches });
    });
    wc.on("enter-html-full-screen", () => {
      this.htmlFullscreen = true;
      this.syncMountedView();
    });
    wc.on("leave-html-full-screen", () => {
      this.htmlFullscreen = false;
      this.syncMountedView();
    });
    wc.on("will-navigate", (e, url) => {
      if (!isExternalUrl(url)) return;
      e.preventDefault();
      void confirmExternalOpen(this.deps.getHost(), url);
    });
    wc.setWindowOpenHandler((details) => this.handleWindowOpen(details));
    wc.on("context-menu", (_e, params) => {
      const host = this.deps.getHost();
      if (!host) return;
      const extItems = this.deps.getExtensions()?.getContextMenuItems(wc, params) ?? [];
      buildContextMenu(wc, params, extItems, (url) => this.create(host, url, true)).popup({ window: host });
    });
  }

  private handleWindowOpen(details: HandlerDetails): Electron.WindowOpenHandlerResponse {
    if (isExternalUrl(details.url)) {
      void confirmExternalOpen(this.deps.getHost(), details.url);
      return { action: "deny" };
    }
    if (isPopupWindow(details)) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          width: 540,
          height: 700,
          webPreferences: { session: this.deps.browserSession, sandbox: true, contextIsolation: true },
        },
      };
    }
    const host = this.deps.getHost();
    if (host) this.create(host, details.url, true);
    return { action: "deny" };
  }

  private detachCurrentView(): void {
    if (this.attachedView && this.hostWindow && !this.hostWindow.isDestroyed()) {
      this.hostWindow.contentView.removeChildView(this.attachedView);
    }
    this.attachedView = null;
  }

  private syncMountedView(): void {
    const win = this.hostWindow && !this.hostWindow.isDestroyed() ? this.hostWindow : null;
    const activeTab = this.activeId !== null ? this.tabs.get(this.activeId) : undefined;
    if (!win || !activeTab || activeTab.wc.isDestroyed() || !this.layout.visible) {
      this.detachCurrentView();
      return;
    }
    if (this.attachedView !== activeTab.view) {
      this.detachCurrentView();
      win.contentView.addChildView(activeTab.view);
      this.attachedView = activeTab.view;
    }
    if (this.htmlFullscreen) {
      const { width, height } = win.getContentBounds();
      activeTab.view.setBounds({ x: 0, y: 0, width, height });
      return;
    }
    const { x, y, width, height } = this.layout;
    activeTab.view.setBounds({
      x: Math.round(x),
      y: Math.round(y),
      width: Math.max(0, Math.round(width)),
      height: Math.max(0, Math.round(height)),
    });
  }
}
