import { randomUUID } from "node:crypto";
import type { BaseWindow, Session, WebContents, WebContentsView } from "electron";
import type { ElectronChromeExtensions } from "electron-chrome-extensions";
import {
  BROWSER_PARTITION,
  isScopedBrowserPartition,
  type BrowserFindResult,
  type BrowserTabEvent,
  type BrowserTabSummary,
  type BrowserViewportLayout,
} from "../../shared/browser-ipc.js";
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
  readonly resolveSession?: (partition: string) => Session;
  readonly getHost: () => BaseWindow | null;
  readonly getShellView: () => WebContentsView | null;
  readonly getExtensions: () => ElectronChromeExtensions | null;
  readonly securityFor: (url: string) => BrowserSiteInfo["security"];
  readonly onTabsChanged: () => void;
  readonly onTabEvent?: (event: BrowserTabEvent) => void;
  readonly onTabClosed: (closed: SavedTabRecord) => void;
  readonly shouldRecordVisit?: (tab: ManagedTab) => boolean;
  readonly shouldRecordClosed?: (tab: ManagedTab) => boolean;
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
  private readonly tabs = new Map<string, ManagedTab>();
  private readonly viewHost: BrowserViewHost;
  private activeUid: string | null = null;
  private layout: BrowserViewportLayout = EMPTY_VIEWPORT_LAYOUT;
  private htmlFullscreen = false;
  private notifyingExtensions = false;

  constructor(private readonly deps: TabPoolDeps) {
    this.viewHost = new BrowserViewHost(deps.getShellView);
  }

  get activeTabUid(): string | null {
    return this.activeUid;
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

  has(uid: string): boolean {
    return this.tabs.has(uid);
  }

  activeUrl(): string | null {
    if (this.activeUid === null) return null;
    const tab = this.tabs.get(this.activeUid);
    if (!tab) return null;
    return tab.wc && !tab.wc.isDestroyed() ? tab.wc.getURL() || tab.url : tab.url;
  }

  activeWebContents(): WebContents | null {
    if (this.activeUid === null) return null;
    const tab = this.tabs.get(this.activeUid);
    return tab?.wc && !tab.wc.isDestroyed() ? tab.wc : null;
  }

  restoreLazy(saved: SavedBrowserSession): void {
    if (this.tabs.size > 0 || saved.tabs.length === 0) return;
    const chosenUid = restoreLazyTabs(this.tabs, saved);
    reorderPinnedTabsFirst(this.tabs);
    // Never restore a task-scoped partition tab as the initial active tab on cold boot.
    const chosen = chosenUid ? this.tabs.get(chosenUid) : undefined;
    if (chosen && !isScopedBrowserPartition(chosen.partition)) {
      this.activeUid = chosen.uid;
    } else {
      const firstShared = [...this.tabs.values()].find((t) => !isScopedBrowserPartition(t.partition));
      this.activeUid = firstShared?.uid ?? null;
    }
    this.deps.onTabsChanged();
  }

  private sessionFor(partition?: string): Session {
    const target = partition && partition.length > 0 ? partition : BROWSER_PARTITION;
    return this.deps.resolveSession?.(target) ?? this.deps.browserSession;
  }

  private usesDefaultExtensions(tab: ManagedTab): boolean {
    return (tab.partition ?? BROWSER_PARTITION) === BROWSER_PARTITION;
  }

  partitionOf(uid: string): string {
    return this.tabs.get(uid)?.partition ?? BROWSER_PARTITION;
  }

  create(
    win: BaseWindow,
    url: string,
    active: boolean,
    emitEvent = true,
    partition = BROWSER_PARTITION,
  ): { uid: string; wc: WebContents } {
    this.attachHost(win);
    const normalized = normalizeBrowserUrl(url);
    const scopedPartition = partition !== BROWSER_PARTITION ? partition : undefined;
    const { view, wc } = createTabView(this.sessionFor(scopedPartition));
    const tab: ManagedTab = {
      uid: randomUUID(),
      view,
      wc,
      url: normalized,
      title: normalized,
      favicon: "",
      ...(scopedPartition ? { partition: scopedPartition } : {}),
    };
    this.tabs.set(tab.uid, tab);
    this.wireTab(tab, wc);
    if (this.usesDefaultExtensions(tab)) this.withExtensionNotify((ext) => ext.addTab(wc, win));
    if (active || this.activeUid === null) {
      this.activeUid = tab.uid;
      this.notifyExtensionSelected(tab);
      this.syncSingleSlotLayout(tab);
    }
    void wc.loadURL(normalized).catch(() => undefined);
    this.syncMountedView();
    this.deps.onTabsChanged();
    if (emitEvent) {
      this.deps.onTabEvent?.({ kind: "created", uid: tab.uid, active: this.activeUid === tab.uid, url: normalized });
    }
    return { uid: tab.uid, wc };
  }

  /** Switch each listed tab to `partition`, immediately reloading materialized tabs into the target session. */
  setTabPartition(uids: readonly string[], partition: string): void {
    const nextPartition = partition !== BROWSER_PARTITION ? partition : undefined;
    const host = this.deps.getHost();
    let changed = false;
    for (const uid of uids) {
      const tab = this.tabs.get(uid);
      if (!tab) continue;
      if ((tab.partition ?? BROWSER_PARTITION) === (nextPartition ?? BROWSER_PARTITION)) continue;
      const wasDefaultExt = this.usesDefaultExtensions(tab);
      const oldWc = tab.wc && !tab.wc.isDestroyed() ? tab.wc : null;
      if (oldWc) {
        this.closeTabDevTools(tab, false);
        tab.url = oldWc.getURL() || tab.url;
        tab.title = oldWc.getTitle() || tab.title;
        if (this.viewHost.isAttachedPage(tab.view)) this.viewHost.detachAll();
        tab.wc = null;
        tab.view = null;
        if (wasDefaultExt) this.withExtensionNotify((ext) => ext.removeTab(oldWc));
        oldWc.close();
      }
      if (nextPartition) tab.partition = nextPartition;
      else delete tab.partition;
      changed = true;
      if (oldWc && host) {
        this.materializeIfNeeded(tab);
        if (this.activeUid === tab.uid) this.notifyExtensionSelected(tab);
      }
    }
    if (!changed) return;
    this.syncMountedView();
    this.deps.onTabsChanged();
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
    if (!this.usesDefaultExtensions(tab)) return;
    const wc = tab.wc && !tab.wc.isDestroyed() ? tab.wc : null;
    if (wc) this.withExtensionNotify((ext) => ext.selectTab(wc));
  }

  private syncSingleSlotLayout(tab: ManagedTab): void {
    if (!this.layout.visible || this.layout.slots?.length !== 1) return;
    const only = this.layout.slots[0];
    if (!only || only.tabUid === tab.uid) return;
    this.layout = { ...this.layout, slots: [{ ...only, tabUid: tab.uid }] };
  }

  private findUidByWebContentsId(wcId: number): string | null {
    for (const tab of this.tabs.values()) {
      if (tab.wc && !tab.wc.isDestroyed() && tab.wc.id === wcId) return tab.uid;
    }
    return null;
  }

  select(uid: string, emitEvent = false): void {
    const tab = this.tabs.get(uid);
    if (!tab) return;
    this.materializeIfNeeded(tab);
    const changed = this.activeUid !== tab.uid;
    this.activeUid = tab.uid;
    this.deps.onTargetUrl?.("");
    if (changed) this.notifyExtensionSelected(tab);
    this.syncSingleSlotLayout(tab);
    this.syncMountedView();
    if (this.activeBrowserFocusTarget(this.layout) === tab.uid) this.focusTabByUid(tab.uid);
    this.deps.onTabsChanged();
    if (emitEvent) this.deps.onTabEvent?.({ kind: "activated", uid: tab.uid });
  }

  /** Reentrancy-safe entry point for `electron-chrome-extensions` `selectTab` callbacks. */
  selectFromExtension(wcId: number): void {
    if (this.notifyingExtensions) return;
    const uid = this.findUidByWebContentsId(wcId);
    if (!uid || this.activeUid === uid) return;
    this.select(uid, true);
  }

  /** Reentrancy-safe entry point for `electron-chrome-extensions` `removeTab` callbacks. */
  closeFromExtension(wcId: number): void {
    if (this.notifyingExtensions) return;
    const uid = this.findUidByWebContentsId(wcId);
    if (!uid) return;
    this.close(uid);
  }

  step(delta: -1 | 1): void {
    const uids = [...this.tabs.keys()];
    if (uids.length < 2 || this.activeUid === null) return;
    const idx = uids.indexOf(this.activeUid);
    if (idx < 0) return;
    const nextUid = uids[(idx + delta + uids.length) % uids.length];
    if (nextUid !== undefined) this.select(nextUid, true);
  }

  jumpToIndex(index: number): void {
    const uids = [...this.tabs.keys()];
    if (uids.length === 0) return;
    const targetIdx = index >= 8 ? uids.length - 1 : index;
    const uid = uids[targetIdx];
    if (uid !== undefined) this.select(uid, true);
  }

  close(uid: string): void {
    const tab = this.tabs.get(uid);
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

  togglePin(uid: string): void {
    const tab = this.tabs.get(uid);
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

  resetPinnedUrl(uid: string): void {
    const tab = this.tabs.get(uid);
    if (!tab?.pinnedUrl) return;
    const target = normalizeBrowserUrl(tab.pinnedUrl);
    tab.url = target;
    if (tab.wc && !tab.wc.isDestroyed()) {
      void tab.wc.loadURL(target).catch(() => undefined);
    }
    this.deps.onTabsChanged();
  }

  discard(uid: string): void {
    const tab = this.tabs.get(uid);
    if (!tab?.wc || tab.wc.isDestroyed()) return;
    this.closeTabDevTools(tab, false);
    tab.url = tab.wc.getURL() || tab.url;
    tab.title = tab.wc.getTitle() || tab.title;
    if (this.viewHost.isAttachedPage(tab.view)) this.viewHost.detachAll();
    const oldWc = tab.wc;
    tab.wc = null;
    tab.view = null;
    if (this.usesDefaultExtensions(tab)) this.withExtensionNotify((ext) => ext.removeTab(oldWc));
    oldWc.close();
    this.deps.onTabsChanged();
  }

  toggleDevTools(): void {
    const tab = this.activeUid !== null ? this.tabs.get(this.activeUid) : null;
    if (!tab?.wc || tab.wc.isDestroyed()) return;
    if (tab.devtoolsView || tab.wc.isDevToolsOpened()) {
      tab.wc.closeDevTools();
      this.closeTabDevTools(tab);
      return;
    }
    this.openDockedDevTools(tab);
  }

  toggleMute(uid: string): void {
    const wc = this.tabs.get(uid)?.wc;
    if (!wc || wc.isDestroyed()) return;
    wc.setAudioMuted(!wc.isAudioMuted());
    this.deps.onTabsChanged();
  }

  reloadTab(uid: string): void {
    const wc = this.tabs.get(uid)?.wc;
    if (wc && !wc.isDestroyed()) wc.reload();
  }

  closeOthers(keepUid: string): void {
    for (const [uid, tab] of [...this.tabs.entries()]) {
      if (uid !== keepUid && !tab.pinnedUrl) this.close(uid);
    }
  }

  tabContextTarget(uid: string): TabContextTarget | null {
    const tab = this.tabs.get(uid);
    return tab ? buildTabContextTarget(tab) : null;
  }

  importBookmarks(items: readonly ChromeImportBookmark[], mode: "pin" | "tabs"): { imported: number; skipped: number } {
    const result = appendBookmarkTabs(this.tabs, items, mode);
    if (result.imported > 0) {
      reorderPinnedTabsFirst(this.tabs);
      this.activeUid ??= [...this.tabs.keys()][0] ?? null;
      this.deps.onTabsChanged();
    }
    return result;
  }

  get count(): number {
    return this.tabs.size;
  }

  private materializeTabs(uids: readonly string[]): boolean {
    let changed = false;
    for (const uid of uids) {
      const tab = this.tabs.get(uid);
      if (!tab || tab.wc) continue;
      this.materializeIfNeeded(tab);
      changed = true;
    }
    return changed;
  }

  private layoutTabUidsToMaterialize(next: BrowserViewportLayout, becameVisible: boolean): readonly string[] {
    if (!next.visible) return [];
    if (next.slots && next.slots.length > 0) return next.slots.map((s) => s.tabUid);
    return becameVisible && this.activeUid !== null ? [this.activeUid] : [];
  }

  private activeBrowserFocusTarget(layout: BrowserViewportLayout): string | null {
    if (!layout.visible || layout.shellOnTop) return null;
    if (layout.slots && layout.slots.length > 0) {
      return layout.slots.find((s) => s.active)?.tabUid ?? null;
    }
    return this.activeUid;
  }

  private canFocusHost(): boolean {
    const host = this.deps.getHost();
    if (!host || host.isDestroyed()) return false;
    return typeof host.isFocused === "function" ? host.isFocused() : true;
  }

  private focusTabByUid(uid: string): void {
    if (!this.canFocusHost()) return;
    const tab = this.tabs.get(uid);
    if (tab?.wc && !tab.wc.isDestroyed()) tab.wc.focus();
  }

  private focusShell(): void {
    if (!this.canFocusHost()) return;
    const shellWc = this.deps.getShellView()?.webContents;
    if (shellWc && !shellWc.isDestroyed()) shellWc.focus();
  }

  setLayout(next: BrowserViewportLayout): void {
    const becameVisible = !this.layout.visible && next.visible;
    const prevFocusTarget = this.activeBrowserFocusTarget(this.layout);
    this.layout = next;
    // Never mutate `activeUid` from layout geometry (otherwise stale in-flight layouts oscillate with `browser:tabs`).
    if (this.materializeTabs(this.layoutTabUidsToMaterialize(next, becameVisible))) {
      this.deps.onTabsChanged();
    }
    this.syncMountedView();
    const nextFocusTarget = this.activeBrowserFocusTarget(next);
    if (nextFocusTarget !== null && nextFocusTarget !== prevFocusTarget) {
      this.focusTabByUid(nextFocusTarget);
    } else if (prevFocusTarget !== null && nextFocusTarget === null) {
      this.focusShell();
    }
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
    return exportTabsSession(this.tabs.values(), this.activeUid);
  }

  dispose(): void {
    this.viewHost.detachAll();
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
    if (this.viewHost.isAttachedDevTools(dtView)) this.viewHost.detachDevTools();
    disposeDevToolsView(dtView);
    this.syncMountedView();
    if (notify) this.deps.onTabsChanged();
  }

  private wireTab(tab: ManagedTab, wc: WebContents): void {
    const tabSession = this.sessionFor(tab.partition);
    const useExt = this.usesDefaultExtensions(tab);
    wireTabWebContents(tab, wc, {
      browserSession: tabSession,
      getHost: this.deps.getHost,
      getExtensions: () => (useExt ? this.deps.getExtensions() : null),
      onTabsChanged: this.deps.onTabsChanged,
      onFindResult: this.deps.onFindResult,
      onHtmlFullscreen: (on) => {
        this.htmlFullscreen = on;
        this.syncMountedView();
      },
      onOpenUrl: (host, url, active) => this.create(host, url, active, true, tab.partition ?? BROWSER_PARTITION),
      onSaveUrlAs: this.deps.onSaveUrlAs,
      onSavePage: this.deps.onSavePage,
      onPrintPage: this.deps.onPrintPage,
      onInspectElement: (target, x, y) => this.inspectElement(target, x, y),
      onDevToolsClosed: (target) => this.closeTabDevTools(target),
      onInputAction: this.deps.onInputAction,
      onVisit: (url, title, titleOnly) => {
        if (this.deps.shouldRecordVisit?.(tab) === false) return;
        this.deps.onVisit?.(url, title, titleOnly);
      },
      onApplyZoom: (targetWc, url) => {
        if (this.deps.zoom?.applyToWebContents(targetWc, url)) this.deps.onTabsChanged();
      },
      onTargetUrl: (target, url) => {
        if (target.uid === this.activeUid) this.deps.onTargetUrl?.(url);
      },
      onTabFocused: (target) => {
        if (target.uid === this.activeUid) return;
        this.activeUid = target.uid;
        this.notifyExtensionSelected(target);
        this.deps.onTabsChanged();
        this.deps.onTabEvent?.({ kind: "activated", uid: target.uid });
      },
      onDestroyed: (closedTab, closedWc) => {
        if (closedTab.wc !== closedWc) return;
        if (useExt && !closedWc.isDestroyed()) this.withExtensionNotify((ext) => ext.removeTab(closedWc));
        this.finalizeRemoval(closedTab);
      },
    });
  }

  private materializeIfNeeded(tab: ManagedTab): void {
    if (tab.wc && !tab.wc.isDestroyed()) return;
    const host = this.deps.getHost();
    if (!host) return;
    const { view, wc } = createTabView(this.sessionFor(tab.partition));
    tab.view = view;
    tab.wc = wc;
    this.wireTab(tab, wc);
    if (this.usesDefaultExtensions(tab)) this.withExtensionNotify((ext) => ext.addTab(wc, host));
    void wc.loadURL(normalizeBrowserUrl(tab.url)).catch(() => undefined);
  }

  private finalizeRemoval(tab: ManagedTab): void {
    if (!this.tabs.has(tab.uid)) return;
    this.closeTabDevTools(tab, false);
    const uids = [...this.tabs.keys()];
    const idx = uids.indexOf(tab.uid);
    this.tabs.delete(tab.uid);
    if (this.viewHost.isAttachedPage(tab.view)) this.viewHost.detachAll();
    if (this.deps.shouldRecordClosed?.(tab) !== false) {
      this.deps.onTabClosed({
        uid: tab.uid,
        url: tab.url,
        title: tab.title,
        favicon: tab.favicon,
        ...(tab.partition ? { partition: tab.partition } : {}),
      });
    }
    if (this.activeUid === tab.uid) {
      this.activeUid = null;
      const fallback = uids[idx + 1] ?? uids[idx - 1];
      if (fallback !== undefined) this.select(fallback, false);
    }
    this.syncMountedView();
    const focusUid = this.activeBrowserFocusTarget(this.layout);
    if (focusUid) this.focusTabByUid(focusUid);
    this.deps.onTabsChanged();
    this.deps.onTabEvent?.({ kind: "closed", uid: tab.uid, nextUid: this.activeUid });
  }

  private closePinnedTab(tab: ManagedTab): void {
    const pinnedUrl = tab.pinnedUrl;
    if (!pinnedUrl) return;
    const wasActive = this.activeUid === tab.uid;
    if (tab.wc && !tab.wc.isDestroyed()) {
      this.discard(tab.uid);
    }
    tab.url = pinnedUrl;
    let activatedUid: string | null = null;
    if (wasActive) {
      const other =
        [...this.tabs.values()].find((t) => t !== tab && !t.pinnedUrl) ??
        [...this.tabs.values()].find((t) => t !== tab);
      if (other) {
        this.select(other.uid, false);
        activatedUid = other.uid;
      }
    }
    this.deps.onTabsChanged();
    if (activatedUid) this.deps.onTabEvent?.({ kind: "activated", uid: activatedUid });
  }

  private syncMountedView(): void {
    const targets = resolveMountableTargets(this.tabs, this.activeUid, this.layout, this.htmlFullscreen);
    this.viewHost.syncMany(targets, this.layout, this.htmlFullscreen);
  }

  hasLiveTabs(): boolean {
    for (const tab of this.tabs.values()) {
      if (tab.wc && !tab.wc.isDestroyed()) return true;
    }
    return false;
  }

  /** Read-only process inventory for Context's Task Manager. */
  inspectLiveTabs(): readonly {
    readonly uid: string;
    readonly title: string;
    readonly url: string;
    readonly webContentsId: number;
    readonly devtoolsWebContentsId: number | null;
  }[] {
    const out: {
      uid: string;
      title: string;
      url: string;
      webContentsId: number;
      devtoolsWebContentsId: number | null;
    }[] = [];
    for (const tab of this.tabs.values()) {
      if (!tab.wc || tab.wc.isDestroyed()) continue;
      const dtWc =
        tab.devtoolsView && !tab.devtoolsView.webContents.isDestroyed() ? tab.devtoolsView.webContents : null;
      out.push({
        uid: tab.uid,
        title: tab.wc.getTitle() || tab.title || tab.url,
        url: tab.wc.getURL() || tab.url,
        webContentsId: tab.wc.id,
        devtoolsWebContentsId: dtWc ? dtWc.id : null,
      });
    }
    return out;
  }

  /** Non-destructively probe live tabs for `beforeunload` handlers that veto leaving (300ms timeout per frame). */
  async findTabsBlockingUnload(): Promise<readonly { readonly uid: string; readonly title: string }[]> {
    const live = [...this.tabs.values()].filter((t): t is ManagedTab & { wc: WebContents } =>
      Boolean(t.wc && !t.wc.isDestroyed()),
    );
    if (live.length === 0) return [];
    const results = await Promise.all(
      live.map(async (tab) => {
        const blocked = await probeTabBeforeUnload(tab.wc);
        if (!blocked) return null;
        const title = tab.wc.isDestroyed() ? tab.title : tab.wc.getTitle() || tab.title || tab.url;
        return { uid: tab.uid, title };
      }),
    );
    return results.filter((r): r is { readonly uid: string; readonly title: string } => r !== null);
  }
}

const BEFORE_UNLOAD_PROBE_TIMEOUT_MS = 300;
const BEFORE_UNLOAD_PROBE_SCRIPT = `(() => {
  try {
    let returnValueSet = false;
    let returnValueText = "";
    const event = new Event("beforeunload", { cancelable: true });
    Object.defineProperty(event, "returnValue", {
      configurable: true,
      get: () => returnValueText,
      set: (value) => {
        returnValueSet = true;
        returnValueText = value === undefined || value === null ? "" : String(value);
      },
    });
    const handler = window.onbeforeunload;
    if (typeof handler === "function") {
      let returned;
      try {
        returned = handler.call(window, event);
      } catch {}
      if (returned !== undefined && returned !== null) return true;
      window.onbeforeunload = null;
      try {
        const prevented = !window.dispatchEvent(event);
        return Boolean(prevented || returnValueSet);
      } finally {
        window.onbeforeunload = handler;
      }
    }
    const prevented = !window.dispatchEvent(event);
    return Boolean(prevented || returnValueSet);
  } catch {
    return false;
  }
})()`;

async function probeFrameBeforeUnload(frame: Electron.WebFrameMain): Promise<boolean> {
  if (frame.isDestroyed()) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), BEFORE_UNLOAD_PROBE_TIMEOUT_MS);
    timer.unref();
  });
  const check = frame
    .executeJavaScript(BEFORE_UNLOAD_PROBE_SCRIPT, false)
    .then((res: unknown) => res === true)
    .catch(() => false);
  const blocked = await Promise.race([check, timeout]);
  clearTimeout(timer);
  return blocked;
}

async function probeTabBeforeUnload(wc: WebContents): Promise<boolean> {
  if (wc.isDestroyed()) return false;
  const frames = wc.mainFrame.framesInSubtree;
  if (frames.length === 0) return false;
  const checks = await Promise.all(frames.map((frame) => probeFrameBeforeUnload(frame)));
  return checks.some(Boolean);
}
