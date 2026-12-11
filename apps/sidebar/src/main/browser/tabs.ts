import { randomUUID } from "node:crypto";
import type { BaseWindow, Session, WebContents, WebContentsView } from "electron";
import type { ElectronChromeExtensions } from "electron-chrome-extensions";
import type { BrowserFindResult, BrowserTabSummary, BrowserViewportLayout } from "../../shared/browser-ipc.js";
import type { BrowserSiteInfo } from "../../shared/browser-overlay.js";
import type { ChromeImportBookmark } from "../../shared/chrome-import.js";
import type { TabContextTarget } from "./context-menu.js";
import { nextZoom, normalizeBrowserUrl } from "./helpers.js";
import type { CaptureTab } from "./media.js";
import type { SavedBrowserSession, SavedTabRecord } from "./session-store.js";
import type { BrowserInputAction } from "./shortcuts.js";
import {
  appendBookmarkTabs,
  buildTabContextTarget,
  createDockedDevToolsView,
  createTabView,
  disposeDevToolsView,
  exportTabsSession,
  findManagedTabByRef,
  listCaptureableTabs,
  reorderPinnedTabsFirst,
  restoreLazyTabs,
  summarizeTab,
  wireTabWebContents,
  type ManagedTab,
} from "./tabs-events.js";
import { BrowserViewHost, EMPTY_VIEWPORT_LAYOUT, resolveMountableTargets } from "./view-host.js";
import type { BrowserZoomStore } from "./zoom-store.js";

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
  readonly onVisit?: (url: string, title: string, titleOnly: boolean) => void;
  readonly onTargetUrl?: (url: string) => void;
  readonly zoom?: BrowserZoomStore;
}

export class BrowserTabPool {
  private readonly tabs = new Map<number, ManagedTab>();
  private readonly materializedIds = new Map<number, number>();
  private readonly viewHost: BrowserViewHost;
  private activeId: number | null = null;
  private virtualSeq = 0;
  private layout: BrowserViewportLayout = EMPTY_VIEWPORT_LAYOUT;
  private htmlFullscreen = false;
  private notifyingExtensions = false;

  constructor(private readonly deps: TabPoolDeps) {
    this.viewHost = new BrowserViewHost(deps.getShellView);
  }

  get activeTabId(): number | null {
    return this.activeId;
  }

  get visible(): boolean {
    return this.layout.visible;
  }

  attachHost(win: BaseWindow): void {
    if (!this.viewHost.attachHost(win, () => this.syncMountedView())) return;
    this.syncMountedView();
  }

  detachHost(win: BaseWindow): void {
    this.viewHost.detachHost(win);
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
    const chosenId = restoreLazyTabs(this.tabs, saved, () => --this.virtualSeq);
    reorderPinnedTabsFirst(this.tabs);
    this.activeId = chosenId ?? [...this.tabs.keys()][0] ?? null;
    this.deps.onTabsChanged();
  }

  create(win: BaseWindow, url: string, active: boolean): { id: number; wc: WebContents } {
    this.attachHost(win);
    const normalized = normalizeBrowserUrl(url);
    const { view, wc } = createTabView(this.deps.browserSession);
    const tab: ManagedTab = { id: wc.id, uid: randomUUID(), view, wc, url: normalized, title: normalized, favicon: "" };
    this.tabs.set(tab.id, tab);
    this.wireTab(tab, wc);
    this.withExtensionNotify((ext) => ext.addTab(wc, win));
    if (active || this.activeId === null) {
      this.activeId = tab.id;
      this.notifyExtensionSelected(tab);
      this.syncSingleSlotLayout(tab);
    }
    void wc.loadURL(normalized).catch(() => undefined);
    this.syncMountedView();
    this.deps.onTabsChanged();
    return { id: tab.id, wc };
  }

  private withExtensionNotify(fn: (ext: ElectronChromeExtensions) => void): void {
    const ext = this.deps.getExtensions();
    if (!ext || this.notifyingExtensions) return;
    this.notifyingExtensions = true;
    try {
      fn(ext);
    } finally {
      this.notifyingExtensions = false;
    }
  }

  private notifyExtensionSelected(tab: ManagedTab): void {
    const wc = tab.wc && !tab.wc.isDestroyed() ? tab.wc : null;
    if (wc) this.withExtensionNotify((ext) => ext.selectTab(wc));
  }

  private syncSingleSlotLayout(tab: ManagedTab): void {
    if (!this.layout.visible || this.layout.slots?.length !== 1) return;
    const only = this.layout.slots[0];
    if (!only || only.tabUid === tab.uid) return;
    this.layout = { ...this.layout, slots: [{ ...only, tabId: tab.id, tabUid: tab.uid }] };
  }

  private resolveTabById(id: number): ManagedTab | undefined {
    const direct = this.tabs.get(id);
    if (direct) return direct;
    const mapped = this.materializedIds.get(id);
    return mapped !== undefined ? this.tabs.get(mapped) : undefined;
  }

  select(id: number): void {
    const tab = this.resolveTabById(id);
    if (!tab) return;
    const materialized = this.materializeIfNeeded(tab);
    const changed = this.activeId !== materialized.id;
    this.activeId = materialized.id;
    this.deps.onTargetUrl?.("");
    if (changed) this.notifyExtensionSelected(materialized);
    this.syncSingleSlotLayout(materialized);
    this.syncMountedView();
    this.deps.onTabsChanged();
  }

  /** Reentrancy-safe entry point for `electron-chrome-extensions` `selectTab` callbacks. */
  selectFromExtension(id: number): void {
    if (this.notifyingExtensions || this.activeId === id || !this.tabs.has(id)) return;
    this.select(id);
  }

  /** Reentrancy-safe entry point for `electron-chrome-extensions` `removeTab` callbacks. */
  closeFromExtension(id: number): void {
    if (this.notifyingExtensions || !this.tabs.has(id)) return;
    this.close(id);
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
    if (tab.pinnedUrl) {
      this.closePinnedTab(tab);
      return;
    }
    if (!tab.wc || tab.wc.isDestroyed()) {
      this.finalizeRemoval(tab);
      return;
    }
    tab.wc.close();
  }

  togglePin(id: number): void {
    const tab = this.tabs.get(id);
    if (!tab) return;
    if (tab.pinnedUrl) {
      tab.pinnedUrl = undefined;
    } else {
      const currentUrl = tab.wc && !tab.wc.isDestroyed() ? tab.wc.getURL() || tab.url : tab.url;
      if (!currentUrl || currentUrl === "about:blank") return;
      tab.pinnedUrl = currentUrl;
    }
    reorderPinnedTabsFirst(this.tabs);
    this.deps.onTabsChanged();
  }

  resetPinnedUrl(id: number): void {
    const tab = this.tabs.get(id);
    if (!tab?.pinnedUrl) return;
    const target = normalizeBrowserUrl(tab.pinnedUrl);
    tab.url = target;
    if (tab.wc && !tab.wc.isDestroyed()) {
      void tab.wc.loadURL(target).catch(() => undefined);
    }
    this.deps.onTabsChanged();
  }

  discard(id: number): void {
    const tab = this.tabs.get(id);
    if (!tab?.wc || tab.wc.isDestroyed()) return;
    this.closeTabDevTools(tab, false);
    tab.url = tab.wc.getURL() || tab.url;
    tab.title = tab.wc.getTitle() || tab.title;
    if (this.viewHost.isAttachedPage(tab.view)) this.viewHost.detachAll();
    const oldWc = tab.wc;
    const newId = --this.virtualSeq;
    tab.wc = null;
    tab.view = null;
    this.tabs.delete(id);
    tab.id = newId;
    this.tabs.set(newId, tab);
    if (this.activeId === id) this.activeId = newId;
    this.withExtensionNotify((ext) => ext.removeTab(oldWc));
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
    for (const [id, tab] of [...this.tabs.entries()]) {
      if (id !== keepId && !tab.pinnedUrl) this.close(id);
    }
  }

  tabContextTarget(id: number): TabContextTarget | null {
    const tab = this.tabs.get(id);
    return tab ? buildTabContextTarget(tab) : null;
  }

  importBookmarks(items: readonly ChromeImportBookmark[], mode: "pin" | "tabs"): { imported: number; skipped: number } {
    const result = appendBookmarkTabs(this.tabs, items, mode, () => --this.virtualSeq);
    if (result.imported > 0) {
      reorderPinnedTabsFirst(this.tabs);
      this.activeId ??= [...this.tabs.keys()][0] ?? null;
      this.deps.onTabsChanged();
    }
    return result;
  }

  get count(): number {
    return this.tabs.size;
  }

  private materializeTabs(refs: readonly { readonly tabId: number; readonly tabUid?: string }[]): boolean {
    let changed = false;
    for (const ref of refs) {
      const tab = findManagedTabByRef(this.tabs, ref);
      if (!tab || tab.wc) continue;
      const wasActive = this.activeId === tab.id;
      const nextTab = this.materializeIfNeeded(tab);
      if (wasActive) this.activeId = nextTab.id;
      changed = true;
    }
    return changed;
  }

  private layoutTabRefsToMaterialize(
    next: BrowserViewportLayout,
    becameVisible: boolean,
  ): readonly { readonly tabId: number; readonly tabUid?: string }[] {
    if (!next.visible) return [];
    if (next.slots && next.slots.length > 0) return next.slots;
    return becameVisible && this.activeId !== null ? [{ tabId: this.activeId }] : [];
  }

  setLayout(next: BrowserViewportLayout): void {
    const becameVisible = !this.layout.visible && next.visible;
    const shellLowered = Boolean(this.layout.shellOnTop) && !next.shellOnTop && next.visible;
    this.layout = next;
    // Never mutate `activeId` from layout geometry (otherwise stale in-flight layouts oscillate with `browser:tabs`).
    if (this.materializeTabs(this.layoutTabRefsToMaterialize(next, becameVisible))) {
      this.deps.onTabsChanged();
    }
    this.syncMountedView();
    if (shellLowered) this.activeWebContents()?.focus();
  }

  setZoom(delta: "in" | "out" | "reset"): void {
    const wc = this.activeWebContents();
    if (!wc) return;
    const factor = nextZoom(wc.getZoomFactor(), delta);
    wc.setZoomFactor(factor);
    const host = this.deps.zoom?.setForUrl(wc.getURL(), factor);
    if (host) this.deps.zoom?.syncHostTabs(this.tabs.values(), host, factor);
    this.deps.onTabsChanged();
  }

  captureableTabs(): CaptureTab[] {
    return listCaptureableTabs(this.tabs.values());
  }

  summaries(): BrowserTabSummary[] {
    return [...this.tabs.values()].map((tab) => summarizeTab(tab, this.deps.securityFor));
  }

  exportSession(): SavedBrowserSession {
    return exportTabsSession(this.tabs.values(), this.activeId);
  }

  dispose(): void {
    this.viewHost.detachAll();
    for (const tab of this.tabs.values()) {
      disposeDevToolsView(tab.devtoolsView);
      tab.devtoolsView = null;
      if (tab.wc && !tab.wc.isDestroyed()) tab.wc.close();
    }
    this.tabs.clear();
    this.materializedIds.clear();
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
    if (this.viewHost.isAttachedDevTools(dtView)) this.viewHost.detachDevTools();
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
      onVisit: this.deps.onVisit,
      onApplyZoom: (targetWc, url) => {
        if (this.deps.zoom?.applyToWebContents(targetWc, url)) this.deps.onTabsChanged();
      },
      onTargetUrl: (target, url) => {
        if (target.id === this.activeId) this.deps.onTargetUrl?.(url);
      },
      onTabFocused: (target) => {
        if (target.id === this.activeId) return;
        this.activeId = target.id;
        this.notifyExtensionSelected(target);
        this.deps.onTabsChanged();
      },
      onDestroyed: (closedTab, closedWc) => {
        if (closedTab.wc !== closedWc) return;
        if (!closedWc.isDestroyed()) this.withExtensionNotify((ext) => ext.removeTab(closedWc));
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
    if (oldId < 0) this.materializedIds.set(oldId, wc.id);
    for (const [k, v] of ordered) this.tabs.set(k === oldId ? wc.id : k, v);
    this.wireTab(tab, wc);
    this.withExtensionNotify((ext) => ext.addTab(wc, host));
    void wc.loadURL(normalizeBrowserUrl(tab.url)).catch(() => undefined);
    return tab;
  }

  private finalizeRemoval(tab: ManagedTab): void {
    if (!this.tabs.has(tab.id)) return;
    this.closeTabDevTools(tab, false);
    const ids = [...this.tabs.keys()];
    const idx = ids.indexOf(tab.id);
    this.tabs.delete(tab.id);
    if (this.viewHost.isAttachedPage(tab.view)) this.viewHost.detachAll();
    this.deps.onTabClosed({ uid: tab.uid, url: tab.url, title: tab.title, favicon: tab.favicon });
    if (this.activeId === tab.id) {
      this.activeId = null;
      const fallback = ids[idx + 1] ?? ids[idx - 1];
      if (fallback !== undefined) this.select(fallback);
    }
    this.syncMountedView();
    if (this.layout.visible && !this.layout.shellOnTop) this.activeWebContents()?.focus();
    this.deps.onTabsChanged();
  }

  private closePinnedTab(tab: ManagedTab): void {
    const pinnedUrl = tab.pinnedUrl;
    if (!pinnedUrl) return;
    const wasActive = this.activeId === tab.id;
    if (tab.wc && !tab.wc.isDestroyed()) {
      this.discard(tab.id);
    }
    tab.url = pinnedUrl;
    if (wasActive) {
      const other =
        [...this.tabs.values()].find((t) => t !== tab && !t.pinnedUrl) ??
        [...this.tabs.values()].find((t) => t !== tab);
      if (other) this.select(other.id);
    }
    this.deps.onTabsChanged();
  }

  private syncMountedView(): void {
    const targets = resolveMountableTargets(this.tabs, this.activeId, this.layout, this.htmlFullscreen);
    this.viewHost.syncMany(targets, this.layout, this.htmlFullscreen);
  }
}
