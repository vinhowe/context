import type { BaseWindow, Session, WebContents, WebContentsView } from "electron";
import type { ElectronChromeExtensions } from "electron-chrome-extensions";
import type { BrowserFindResult, BrowserTabSummary, BrowserViewportLayout } from "../../shared/browser-ipc.js";
import type { BrowserSiteInfo } from "../../shared/browser-overlay.js";
import type { TabContextTarget } from "./context-menu.js";
import { computeSplitBounds } from "./devtools.js";
import { nextZoom, normalizeBrowserUrl } from "./helpers.js";
import type { CaptureTab } from "./media.js";
import type { SavedBrowserSession, SavedTabRecord } from "./session-store.js";
import type { BrowserInputAction } from "./shortcuts.js";
import {
  computeTabBounds,
  createDockedDevToolsView,
  createTabView,
  disposeDevToolsView,
  exportTabsSession,
  summarizeTab,
  wireTabWebContents,
  type ManagedTab,
} from "./tabs-events.js";

export interface TabPoolDeps {
  readonly browserSession: Session;
  readonly getHost: () => BaseWindow | null;
  readonly getShellView: () => WebContentsView | null;
  readonly getExtensions: () => ElectronChromeExtensions | null;
  readonly securityFor: (url: string) => BrowserSiteInfo["security"];
  readonly onTabsChanged: () => void;
  readonly onTabClosed: (closed: SavedTabRecord) => void;
  readonly onFindResult: (res: BrowserFindResult) => void;
  readonly onSaveUrlAs: (wc: WebContents, url: string) => void;
  readonly onSavePage: () => void;
  readonly onPrintPage: () => void;
  readonly onInputAction: (action: BrowserInputAction) => void;
}

export class BrowserTabPool {
  private readonly tabs = new Map<number, ManagedTab>();
  private attachedView: WebContentsView | null = null;
  private attachedDevToolsView: WebContentsView | null = null;
  private hostWindow: BaseWindow | null = null;
  private activeId: number | null = null;
  private virtualSeq = 0;
  private layout: BrowserViewportLayout = {
    x: 0,
    y: 0,
    rightInset: 0,
    bottomInset: 0,
    width: 0,
    height: 0,
    visible: false,
    shellOnTop: false,
  };
  private htmlFullscreen = false;

  constructor(private readonly deps: TabPoolDeps) {}

  get activeTabId(): number | null {
    return this.activeId;
  }

  get visible(): boolean {
    return this.layout.visible;
  }

  attachHost(win: BaseWindow): void {
    if (this.hostWindow === win) return;
    this.hostWindow = win;
    this.attachedView = null;
    this.attachedDevToolsView = null;
    win.on("resize", () => this.syncBoundsFromHost());
    this.syncMountedView();
  }

  detachHost(win: BaseWindow): void {
    if (this.hostWindow !== win) return;
    this.hostWindow = null;
    this.attachedView = null;
    this.attachedDevToolsView = null;
  }

  has(id: number): boolean {
    return this.tabs.has(id);
  }

  activeUrl(): string | null {
    if (this.activeId === null) return null;
    const tab = this.tabs.get(this.activeId);
    if (!tab) return null;
    return tab.wc && !tab.wc.isDestroyed() ? tab.wc.getURL() || tab.url : tab.url;
  }

  activeWebContents(): WebContents | null {
    if (this.activeId === null) return null;
    const tab = this.tabs.get(this.activeId);
    return tab?.wc && !tab.wc.isDestroyed() ? tab.wc : null;
  }

  restoreLazy(saved: SavedBrowserSession): void {
    if (this.tabs.size > 0 || saved.tabs.length === 0) return;
    let chosenId: number | null = null;
    for (let i = 0; i < saved.tabs.length; i++) {
      const rec = saved.tabs[i];
      if (!rec) continue;
      const id = --this.virtualSeq;
      this.tabs.set(id, { id, view: null, wc: null, url: rec.url, title: rec.title, favicon: rec.favicon });
      if (i === saved.activeIndex) chosenId = id;
    }
    this.activeId = chosenId ?? [...this.tabs.keys()][0] ?? null;
    this.deps.onTabsChanged();
  }

  create(win: BaseWindow, url: string, active: boolean): { id: number; wc: WebContents } {
    this.attachHost(win);
    const normalized = normalizeBrowserUrl(url);
    const { view, wc } = createTabView(this.deps.browserSession);
    const tab: ManagedTab = { id: wc.id, view, wc, url: normalized, title: normalized, favicon: "" };
    this.tabs.set(tab.id, tab);
    this.wireTab(tab, wc);
    this.deps.getExtensions()?.addTab(wc, win);
    if (active || this.activeId === null) {
      this.activeId = tab.id;
      this.deps.getExtensions()?.selectTab(wc);
    }
    void wc.loadURL(normalized);
    this.syncMountedView();
    this.deps.onTabsChanged();
    return { id: tab.id, wc };
  }

  select(id: number): void {
    const tab = this.tabs.get(id);
    if (!tab) return;
    const materialized = this.materializeIfNeeded(tab);
    this.activeId = materialized.id;
    if (materialized.wc && !materialized.wc.isDestroyed()) {
      this.deps.getExtensions()?.selectTab(materialized.wc);
    }
    this.syncMountedView();
    this.deps.onTabsChanged();
  }

  step(delta: -1 | 1): void {
    const ids = [...this.tabs.keys()];
    if (ids.length < 2 || this.activeId === null) return;
    const idx = ids.indexOf(this.activeId);
    if (idx < 0) return;
    const nextId = ids[(idx + delta + ids.length) % ids.length];
    if (nextId !== undefined) this.select(nextId);
  }

  jumpToIndex(index: number): void {
    const ids = [...this.tabs.keys()];
    if (ids.length === 0) return;
    const targetIdx = index >= 8 ? ids.length - 1 : index;
    const id = ids[targetIdx];
    if (id !== undefined) this.select(id);
  }

  close(id: number): void {
    const tab = this.tabs.get(id);
    if (!tab) return;
    if (!tab.wc || tab.wc.isDestroyed()) {
      this.finalizeRemoval(tab);
      return;
    }
    tab.wc.close();
  }

  discard(id: number): void {
    const tab = this.tabs.get(id);
    if (!tab?.wc || tab.wc.isDestroyed()) return;
    this.closeTabDevTools(tab, false);
    tab.url = tab.wc.getURL() || tab.url;
    tab.title = tab.wc.getTitle() || tab.title;
    if (this.attachedView === tab.view) this.detachCurrentView();
    const oldWc = tab.wc;
    const newId = --this.virtualSeq;
    tab.wc = null;
    tab.view = null;
    this.tabs.delete(id);
    tab.id = newId;
    this.tabs.set(newId, tab);
    if (this.activeId === id) this.activeId = newId;
    this.deps.getExtensions()?.removeTab(oldWc);
    oldWc.close();
    this.deps.onTabsChanged();
  }

  toggleDevTools(): void {
    const tab = this.activeId !== null ? this.tabs.get(this.activeId) : null;
    if (!tab?.wc || tab.wc.isDestroyed()) return;
    if (tab.devtoolsView || tab.wc.isDevToolsOpened()) {
      tab.wc.closeDevTools();
      this.closeTabDevTools(tab);
      return;
    }
    this.openDockedDevTools(tab);
  }

  toggleMute(id: number): void {
    const wc = this.tabs.get(id)?.wc;
    if (!wc || wc.isDestroyed()) return;
    wc.setAudioMuted(!wc.isAudioMuted());
    this.deps.onTabsChanged();
  }

  reloadTab(id: number): void {
    const wc = this.tabs.get(id)?.wc;
    if (wc && !wc.isDestroyed()) wc.reload();
  }

  closeOthers(keepId: number): void {
    for (const id of [...this.tabs.keys()]) {
      if (id !== keepId) this.close(id);
    }
  }

  tabContextTarget(id: number): TabContextTarget | null {
    const tab = this.tabs.get(id);
    if (!tab) return null;
    const wc = tab.wc && !tab.wc.isDestroyed() ? tab.wc : null;
    return {
      id: tab.id,
      url: wc ? wc.getURL() || tab.url : tab.url,
      unloaded: !wc,
      muted: wc ? wc.isAudioMuted() : false,
    };
  }

  get count(): number {
    return this.tabs.size;
  }

  setLayout(next: BrowserViewportLayout): void {
    const becameVisible = !this.layout.visible && next.visible;
    const shellLowered = Boolean(this.layout.shellOnTop) && !next.shellOnTop && next.visible;
    this.layout = next;
    if (becameVisible && this.activeId !== null) {
      const active = this.tabs.get(this.activeId);
      if (active && !active.wc) {
        this.activeId = this.materializeIfNeeded(active).id;
        this.deps.onTabsChanged();
      }
    }
    this.syncMountedView();
    if (shellLowered) this.activeWebContents()?.focus();
  }

  setZoom(delta: "in" | "out" | "reset"): void {
    const wc = this.activeWebContents();
    if (!wc) return;
    wc.setZoomFactor(nextZoom(wc.getZoomFactor(), delta));
    this.deps.onTabsChanged();
  }

  captureableTabs(): CaptureTab[] {
    const out: CaptureTab[] = [];
    for (const tab of this.tabs.values()) {
      if (!tab.wc || tab.wc.isDestroyed()) continue;
      out.push({ id: tab.id, title: tab.wc.getTitle() || tab.wc.getURL() || "Tab", url: tab.wc.getURL(), wc: tab.wc });
    }
    return out;
  }

  summaries(): BrowserTabSummary[] {
    return [...this.tabs.values()].map((tab) => summarizeTab(tab, this.deps.securityFor));
  }

  exportSession(): SavedBrowserSession {
    return exportTabsSession(this.tabs.values(), this.activeId);
  }

  dispose(): void {
    this.detachCurrentView();
    for (const tab of this.tabs.values()) {
      disposeDevToolsView(tab.devtoolsView);
      tab.devtoolsView = null;
      if (tab.wc && !tab.wc.isDestroyed()) tab.wc.close();
    }
    this.tabs.clear();
  }

  private ensureDevToolsAttached(tab: ManagedTab): boolean {
    if (!tab.wc || tab.wc.isDestroyed()) return false;
    if (!tab.devtoolsView) {
      const dtView = createDockedDevToolsView(this.deps.onInputAction);
      tab.devtoolsView = dtView;
      tab.wc.setDevToolsWebContents(dtView.webContents);
      tab.wc.openDevTools({ mode: "detach", activate: true });
    }
    return true;
  }

  private openDockedDevTools(tab: ManagedTab): void {
    if (!this.ensureDevToolsAttached(tab)) return;
    this.syncMountedView();
    this.deps.onTabsChanged();
  }

  private inspectElement(tab: ManagedTab, x: number, y: number): void {
    if (!this.ensureDevToolsAttached(tab) || !tab.wc) return;
    tab.wc.inspectElement(x, y);
    this.syncMountedView();
    this.deps.onTabsChanged();
  }

  private closeTabDevTools(tab: ManagedTab, notify = true): void {
    if (!tab.devtoolsView) return;
    const dtView = tab.devtoolsView;
    tab.devtoolsView = null;
    if (this.attachedDevToolsView === dtView) this.detachDevToolsView();
    disposeDevToolsView(dtView);
    this.syncMountedView();
    if (notify) this.deps.onTabsChanged();
  }

  private wireTab(tab: ManagedTab, wc: WebContents): void {
    wireTabWebContents(tab, wc, {
      browserSession: this.deps.browserSession,
      getHost: this.deps.getHost,
      getExtensions: this.deps.getExtensions,
      onTabsChanged: this.deps.onTabsChanged,
      onFindResult: this.deps.onFindResult,
      onHtmlFullscreen: (on) => {
        this.htmlFullscreen = on;
        this.syncMountedView();
      },
      onOpenUrl: (host, url, active) => this.create(host, url, active),
      onSaveUrlAs: this.deps.onSaveUrlAs,
      onSavePage: this.deps.onSavePage,
      onPrintPage: this.deps.onPrintPage,
      onInspectElement: (target, x, y) => this.inspectElement(target, x, y),
      onDevToolsClosed: (target) => this.closeTabDevTools(target),
      onInputAction: this.deps.onInputAction,
      onDestroyed: (closedTab, closedWc) => {
        if (closedTab.wc !== closedWc) return;
        if (!closedWc.isDestroyed()) this.deps.getExtensions()?.removeTab(closedWc);
        this.finalizeRemoval(closedTab);
      },
    });
  }

  private materializeIfNeeded(tab: ManagedTab): ManagedTab {
    if (tab.wc && !tab.wc.isDestroyed()) return tab;
    const host = this.deps.getHost();
    if (!host) return tab;
    const oldId = tab.id;
    const { view, wc } = createTabView(this.deps.browserSession);
    const ordered = [...this.tabs.entries()];
    this.tabs.clear();
    tab.id = wc.id;
    tab.view = view;
    tab.wc = wc;
    for (const [k, v] of ordered) this.tabs.set(k === oldId ? wc.id : k, v);
    this.wireTab(tab, wc);
    this.deps.getExtensions()?.addTab(wc, host);
    void wc.loadURL(normalizeBrowserUrl(tab.url));
    return tab;
  }

  private finalizeRemoval(tab: ManagedTab): void {
    if (!this.tabs.has(tab.id)) return;
    this.closeTabDevTools(tab, false);
    const ids = [...this.tabs.keys()];
    const idx = ids.indexOf(tab.id);
    this.tabs.delete(tab.id);
    if (this.attachedView === tab.view) this.detachCurrentView();
    this.deps.onTabClosed({ url: tab.url, title: tab.title, favicon: tab.favicon });
    if (this.activeId === tab.id) {
      this.activeId = null;
      const fallback = ids[idx + 1] ?? ids[idx - 1];
      if (fallback !== undefined) this.select(fallback);
    }
    this.syncMountedView();
    this.deps.onTabsChanged();
  }

  private detachDevToolsView(): void {
    if (this.attachedDevToolsView && this.hostWindow && !this.hostWindow.isDestroyed()) {
      this.hostWindow.contentView.removeChildView(this.attachedDevToolsView);
    }
    this.attachedDevToolsView = null;
  }

  private detachCurrentView(): void {
    this.detachDevToolsView();
    if (this.attachedView && this.hostWindow && !this.hostWindow.isDestroyed()) {
      this.hostWindow.contentView.removeChildView(this.attachedView);
    }
    this.attachedView = null;
  }

  private syncBoundsFromHost(): void {
    if (!this.attachedView || !this.hostWindow || this.hostWindow.isDestroyed() || !this.layout.visible) return;
    const full = computeTabBounds(this.layout, this.hostWindow.getContentBounds(), this.htmlFullscreen);
    const split = computeSplitBounds(
      full,
      this.attachedDevToolsView !== null,
      this.layout.devtoolsWidth,
      this.htmlFullscreen,
    );
    this.attachedView.setBounds(split.page);
    if (this.attachedDevToolsView && split.devtools) {
      this.attachedDevToolsView.setBounds(split.devtools);
    }
  }

  private activeMountableTab(): { view: WebContentsView; devtoolsView: WebContentsView | null } | null {
    if (!this.layout.visible || this.activeId === null) return null;
    const tab = this.tabs.get(this.activeId);
    if (!tab?.view || !tab.wc || tab.wc.isDestroyed()) return null;
    const dtView =
      !this.htmlFullscreen && tab.devtoolsView && !tab.devtoolsView.webContents.isDestroyed() ? tab.devtoolsView : null;
    return { view: tab.view, devtoolsView: dtView };
  }

  private attachDevToolsChild(win: BaseWindow, target: WebContentsView | null): void {
    if (this.attachedDevToolsView === target) return;
    this.detachDevToolsView();
    if (!target) return;
    win.contentView.addChildView(target);
    this.attachedDevToolsView = target;
  }

  private applyViewZOrder(win: BaseWindow, page: WebContentsView, devtools: WebContentsView | null): void {
    const shell = this.deps.getShellView();
    if (this.layout.shellOnTop && shell) {
      win.contentView.addChildView(shell);
      return;
    }
    win.contentView.addChildView(page);
    if (devtools) win.contentView.addChildView(devtools);
  }

  private syncMountedView(): void {
    const win = this.hostWindow && !this.hostWindow.isDestroyed() ? this.hostWindow : null;
    const target = win ? this.activeMountableTab() : null;
    if (!win || !target) {
      this.detachCurrentView();
      return;
    }
    if (this.attachedView !== target.view) {
      this.detachCurrentView();
      win.contentView.addChildView(target.view);
      this.attachedView = target.view;
    }
    this.attachDevToolsChild(win, target.devtoolsView);
    this.applyViewZOrder(win, target.view, target.devtoolsView);
    this.syncBoundsFromHost();
  }
}
