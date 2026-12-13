import { randomUUID } from "node:crypto";
import {
  nativeTheme,
  WebContentsView,
  type BaseWindow,
  type BrowserWindow,
  type HandlerDetails,
  type Session,
  type WebContents,
} from "electron";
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
import { buildPageContextMenu, type TabContextTarget } from "./context-menu.js";
import { shouldForwardDevToolsAction } from "./devtools.js";
import { confirmExternalOpen, wireBeforeUnload } from "./dialogs.js";
import {
  buildLoadErrorUrl,
  formatPopupTitle,
  isExternalUrl,
  isPopupWindow,
  nextZoom,
  normalizeBrowserUrl,
} from "./helpers.js";
import type { CaptureTab } from "./media.js";
import type { SavedBrowserSession, SavedTabRecord } from "./session-store.js";
import { matchBrowserInput, type BrowserInputAction } from "./shortcuts.js";
import { BrowserViewHost, EMPTY_VIEWPORT_LAYOUT, resolveMountableTargets } from "./view-host.js";
import type { BrowserZoomStore } from "./zoom-store.js";

const ERR_ABORTED = -3;

/** Standard web canvas color (matches Chrome/Safari) so pages without an explicit CSS background remain legible. */
export const BROWSER_PAGE_BACKGROUND = "#ffffff";

const devtoolsSurfaceColor = (): string => (nativeTheme.shouldUseDarkColors ? "#171717" : "#fafafa");

export interface ManagedTab {
  readonly uid: string;
  view: WebContentsView | null;
  wc: WebContents | null;
  devtoolsView?: WebContentsView | null;
  url: string;
  title: string;
  favicon: string;
  pinnedUrl?: string;
  partition?: string;
  crashed?: boolean;
}

export interface TabPoolDeps {
  readonly browserSession: Session;
  readonly resolveSession?: (partition: string) => Session;
  readonly getHost: () => BaseWindow | null;
  readonly getShellView: () => WebContentsView | null;
  readonly getOverlayView?: () => WebContentsView | null;
  readonly isOverlayFocused?: () => boolean;
  readonly getExtensions: () => ElectronChromeExtensions | null;
  readonly securityFor: (url: string) => BrowserSiteInfo["security"];
  readonly onTabsChanged: () => void;
  readonly onTabEvent?: (event: BrowserTabEvent) => void;
  readonly onTabClosed?: (closed: SavedTabRecord) => void;
  readonly shouldRecordVisit?: (tab: ManagedTab) => boolean;
  readonly shouldRecordClosed?: (tab: ManagedTab) => boolean;
  readonly onFindResult?: (res: BrowserFindResult) => void;
  readonly onSaveUrlAs?: (wc: WebContents, url: string) => void;
  readonly onSavePage?: () => void;
  readonly onPrintPage?: () => void;
  readonly onInputAction?: (action: BrowserInputAction) => void;
  readonly onVisit?: (url: string, title: string, titleOnly: boolean) => void;
  readonly onTargetUrl?: (url: string) => void;
  readonly zoom?: BrowserZoomStore;
}

function liveWc(tab: ManagedTab | undefined): WebContents | null {
  return tab?.wc && !tab.wc.isDestroyed() ? tab.wc : null;
}

function tabUrl(tab: ManagedTab): string {
  const wc = liveWc(tab);
  return wc ? wc.getURL() || tab.url : tab.url;
}

function tabTitle(tab: ManagedTab): string {
  const wc = liveWc(tab);
  return wc ? wc.getTitle() || tab.title : tab.title;
}

export function summarizeTab(
  tab: ManagedTab,
  securityFor: (url: string) => BrowserSiteInfo["security"],
): BrowserTabSummary {
  const pinFields = tab.pinnedUrl ? { pinned: true, pinnedUrl: tab.pinnedUrl } : { pinned: false };
  const partitionFields = tab.partition && tab.partition !== BROWSER_PARTITION ? { partition: tab.partition } : {};
  const wc = liveWc(tab);
  if (!wc) {
    return {
      uid: tab.uid,
      webContentsId: null,
      title: tab.title || tab.url || "New Tab",
      url: tab.url,
      loading: false,
      unloaded: true,
      audible: false,
      muted: false,
      crashed: false,
      devtoolsOpen: false,
      canGoBack: false,
      canGoForward: false,
      zoom: 100,
      favicon: tab.favicon,
      security: securityFor(tab.url),
      ...pinFields,
      ...partitionFields,
    };
  }
  const url = wc.getURL() || tab.url;
  return {
    uid: tab.uid,
    webContentsId: wc.id,
    title: wc.getTitle() || url || "New Tab",
    url,
    loading: wc.isLoading(),
    unloaded: false,
    audible: wc.isCurrentlyAudible(),
    muted: wc.isAudioMuted(),
    crashed: Boolean(tab.crashed),
    devtoolsOpen: Boolean(tab.devtoolsView) || wc.isDevToolsOpened(),
    canGoBack: wc.navigationHistory.canGoBack(),
    canGoForward: wc.navigationHistory.canGoForward(),
    zoom: Math.round(wc.getZoomFactor() * 100),
    favicon: tab.favicon,
    security: securityFor(url),
    ...pinFields,
    ...partitionFields,
  };
}

export function exportTabsSession(tabs: Iterable<ManagedTab>, activeUid: string | null): SavedBrowserSession {
  const list = [...tabs];
  return {
    tabs: list.map((t) => ({
      uid: t.uid,
      url: tabUrl(t),
      title: tabTitle(t),
      favicon: t.favicon,
      ...(t.pinnedUrl ? { pinnedUrl: t.pinnedUrl } : {}),
      ...(t.partition && t.partition !== BROWSER_PARTITION ? { partition: t.partition } : {}),
    })),
    activeIndex: list.findIndex((t) => t.uid === activeUid),
  };
}

export function createTabView(browserSession: Session): { view: WebContentsView; wc: WebContents } {
  const view = new WebContentsView({
    webPreferences: {
      session: browserSession,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  view.setBackgroundColor(BROWSER_PAGE_BACKGROUND);
  return { view, wc: view.webContents };
}

/** Create a fresh, un-navigated WebContentsView suitable for `webContents.setDevToolsWebContents()`. */
export function createDockedDevToolsView(onInputAction?: (action: BrowserInputAction) => void): WebContentsView {
  const view = new WebContentsView({
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const syncTheme = (): void => {
    if (!view.webContents.isDestroyed()) view.setBackgroundColor(devtoolsSurfaceColor());
  };
  syncTheme();
  nativeTheme.on("updated", syncTheme);
  view.webContents.once("destroyed", () => nativeTheme.removeListener("updated", syncTheme));
  view.webContents.on("before-input-event", (event, input) => {
    const action = matchBrowserInput(input);
    if (action && shouldForwardDevToolsAction(action)) {
      event.preventDefault();
      onInputAction?.(action);
    }
  });
  return view;
}

function disposeDevToolsView(view: WebContentsView | null | undefined): void {
  if (view && !view.webContents.isDestroyed()) view.webContents.close();
}

function wireExternalRedirects(wc: WebContents, getParent: () => BaseWindow | null): void {
  wc.on("will-navigate", (e, url) => {
    if (!isExternalUrl(url)) return;
    e.preventDefault();
    void confirmExternalOpen(getParent(), url);
  });
  wc.on("will-redirect", (e, url, _isInPlace, isMainFrame) => {
    if (!isMainFrame || !isExternalUrl(url)) return;
    e.preventDefault();
    void confirmExternalOpen(getParent(), url);
  });
}

function wirePopupOriginTitle(childWin: BrowserWindow, getParent: () => BaseWindow | null): void {
  wireExternalRedirects(childWin.webContents, () => (childWin.isDestroyed() ? getParent() : childWin));
  const updateTitle = () => {
    if (!childWin.isDestroyed() && !childWin.webContents.isDestroyed()) {
      childWin.setTitle(formatPopupTitle(childWin.webContents.getURL(), childWin.webContents.getTitle()));
    }
  };
  childWin.webContents.on("did-navigate", updateTitle);
  childWin.webContents.on("did-navigate-in-page", updateTitle);
  childWin.webContents.on("page-title-updated", (e) => {
    e.preventDefault();
    updateTitle();
  });
  updateTitle();
}

function reorderPinnedTabsFirst(tabs: Map<string, ManagedTab>): void {
  const entries = [...tabs.entries()];
  const ordered = [...entries.filter(([, t]) => Boolean(t.pinnedUrl)), ...entries.filter(([, t]) => !t.pinnedUrl)];
  tabs.clear();
  for (const [k, v] of ordered) tabs.set(k, v);
}

const STALE_SINGLE_SLOT_GUARD_MS = 250;

export class BrowserTabPool {
  private readonly tabs = new Map<string, ManagedTab>();
  private readonly viewHost: BrowserViewHost;
  private activeUid: string | null = null;
  private layout: BrowserViewportLayout = EMPTY_VIEWPORT_LAYOUT;
  private htmlFullscreen = false;
  private notifyingExtensions = false;
  private pendingSingleSlotUid: string | null = null;
  private pendingSingleSlotAt = 0;
  private pendingUserFocusUid: string | null = null;
  private pendingUserFocusAt = 0;
  private suppressingFocusActivate = false;

  constructor(private readonly deps: TabPoolDeps) {
    this.viewHost = new BrowserViewHost();
  }

  get activeTabUid(): string | null {
    return this.activeUid;
  }

  get visible(): boolean {
    return this.layout.visible;
  }

  get count(): number {
    return this.tabs.size;
  }

  attachHost(win: BaseWindow): void {
    if (this.viewHost.attachHost(win, () => this.syncMountedView(), this.deps.getOverlayView)) this.syncMountedView();
  }

  detachHost(win: BaseWindow): void {
    this.viewHost.detachHost(win);
  }

  has(uid: string): boolean {
    return this.tabs.has(uid);
  }

  activeUrl(): string | null {
    const tab = this.activeUid !== null ? this.tabs.get(this.activeUid) : undefined;
    return tab ? tabUrl(tab) : null;
  }

  activeWebContents(): WebContents | null {
    return this.activeUid !== null ? liveWc(this.tabs.get(this.activeUid)) : null;
  }

  restoreLazy(saved: SavedBrowserSession): void {
    if (this.tabs.size > 0 || saved.tabs.length === 0) return;
    let chosenUid: string | null = null;
    for (let i = 0; i < saved.tabs.length; i++) {
      const rec = saved.tabs[i];
      if (!rec) continue;
      const uid = rec.uid && rec.uid.length > 0 && !this.tabs.has(rec.uid) ? rec.uid : randomUUID();
      this.tabs.set(uid, {
        uid,
        view: null,
        wc: null,
        url: rec.url,
        title: rec.title,
        favicon: rec.favicon,
        ...(rec.pinnedUrl ? { pinnedUrl: rec.pinnedUrl } : {}),
        ...(rec.partition && rec.partition !== BROWSER_PARTITION ? { partition: rec.partition } : {}),
      });
      if (i === saved.activeIndex) chosenUid = uid;
    }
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
      const oldWc = liveWc(tab);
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
  select(uid: string, emitEvent = false): void {
    const tab = this.tabs.get(uid);
    if (!tab) return;
    this.materializeIfNeeded(tab);
    const changed = this.activeUid !== tab.uid;
    this.activeUid = tab.uid;
    if (this.pendingUserFocusUid !== null && this.pendingUserFocusUid !== tab.uid) {
      this.pendingUserFocusUid = null;
    }
    if (!this.layout.slots || this.layout.slots.length <= 1) {
      this.pendingSingleSlotUid = tab.uid;
      this.pendingSingleSlotAt = Date.now();
    } else {
      this.pendingSingleSlotUid = null;
    }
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
    if (uid) this.close(uid);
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
    const uid = uids[index >= 8 ? uids.length - 1 : index];
    if (uid !== undefined) this.select(uid, true);
  }

  close(uid: string): void {
    const tab = this.tabs.get(uid);
    if (!tab) return;
    if (tab.pinnedUrl) {
      this.closePinnedTab(tab);
      return;
    }
    const wc = liveWc(tab);
    if (!wc) {
      this.finalizeRemoval(tab);
      return;
    }
    wc.close();
  }

  togglePin(uid: string): void {
    const tab = this.tabs.get(uid);
    if (!tab) return;
    if (tab.pinnedUrl) {
      tab.pinnedUrl = undefined;
    } else {
      const currentUrl = tabUrl(tab);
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
    void liveWc(tab)
      ?.loadURL(target)
      .catch(() => undefined);
    this.deps.onTabsChanged();
  }

  discard(uid: string): void {
    const tab = this.tabs.get(uid);
    const oldWc = liveWc(tab);
    if (!tab || !oldWc) return;
    this.closeTabDevTools(tab, false);
    tab.url = oldWc.getURL() || tab.url;
    tab.title = oldWc.getTitle() || tab.title;
    if (this.viewHost.isAttachedPage(tab.view)) this.viewHost.detachAll();
    tab.wc = null;
    tab.view = null;
    if (this.usesDefaultExtensions(tab)) this.withExtensionNotify((ext) => ext.removeTab(oldWc));
    oldWc.close();
    this.deps.onTabsChanged();
  }

  toggleDevTools(): void {
    const tab = this.activeUid !== null ? this.tabs.get(this.activeUid) : null;
    const wc = tab ? liveWc(tab) : null;
    if (!tab || !wc) return;
    if (tab.devtoolsView || wc.isDevToolsOpened()) {
      wc.closeDevTools();
      this.closeTabDevTools(tab);
      return;
    }
    if (this.ensureDevToolsAttached(tab)) {
      this.syncMountedView();
      this.deps.onTabsChanged();
    }
  }

  toggleMute(uid: string): void {
    const wc = liveWc(this.tabs.get(uid));
    if (!wc) return;
    wc.setAudioMuted(!wc.isAudioMuted());
    this.deps.onTabsChanged();
  }

  reloadTab(uid: string): void {
    liveWc(this.tabs.get(uid))?.reload();
  }

  closeOthers(keepUid: string): void {
    for (const [uid, tab] of [...this.tabs.entries()]) {
      if (uid !== keepUid && !tab.pinnedUrl) this.close(uid);
    }
  }

  tabContextTarget(uid: string): TabContextTarget | null {
    const tab = this.tabs.get(uid);
    if (!tab) return null;
    const wc = liveWc(tab);
    return {
      uid: tab.uid,
      url: tabUrl(tab),
      unloaded: !wc,
      muted: wc ? wc.isAudioMuted() : false,
      pinned: Boolean(tab.pinnedUrl),
      ...(tab.pinnedUrl ? { pinnedUrl: tab.pinnedUrl } : {}),
    };
  }

  importBookmarks(items: readonly ChromeImportBookmark[], mode: "pin" | "tabs"): { imported: number; skipped: number } {
    const existing = new Set<string>();
    for (const t of this.tabs.values()) {
      const live = tabUrl(t);
      if (live) existing.add(normalizeBrowserUrl(live));
      if (t.pinnedUrl) existing.add(normalizeBrowserUrl(t.pinnedUrl));
    }
    let imported = 0;
    let skipped = 0;
    for (const item of items) {
      const normalized = normalizeBrowserUrl(item.url);
      if (existing.has(normalized)) {
        skipped += 1;
        continue;
      }
      existing.add(normalized);
      const uid = randomUUID();
      this.tabs.set(uid, {
        uid,
        view: null,
        wc: null,
        url: normalized,
        title: item.title || normalized,
        favicon: "",
        ...(mode === "pin" ? { pinnedUrl: normalized } : {}),
      });
      imported += 1;
    }
    if (imported > 0) {
      reorderPinnedTabsFirst(this.tabs);
      this.activeUid ??= [...this.tabs.keys()][0] ?? null;
      this.deps.onTabsChanged();
    }
    return { imported, skipped };
  }

  private activeBrowserFocusTarget(layout: BrowserViewportLayout): string | null {
    if (!layout.visible || layout.pagesHidden || layout.shellHasFocus || this.deps.isOverlayFocused?.()) return null;
    if (layout.slots && layout.slots.length > 0) {
      return layout.slots.find((s) => s.active)?.tabUid ?? null;
    }
    return this.activeUid;
  }

  /** Restore focus to the active browser tab when Layer 2 overlayView releases focus. */
  syncOverlayFocus(overlayFocused: boolean): boolean {
    if (overlayFocused) return false;
    const target = this.activeBrowserFocusTarget(this.layout);
    if (target === null) return false;
    this.focusTabByUid(target);
    return true;
  }

  private canFocusHost(): boolean {
    const host = this.deps.getHost();
    if (!host || host.isDestroyed()) return false;
    return typeof host.isFocused === "function" ? host.isFocused() : true;
  }

  private focusTabByUid(uid: string): void {
    if (!this.canFocusHost()) return;
    const tab = this.tabs.get(uid);
    if (!tab?.wc || tab.wc.isDestroyed()) return;
    if (typeof tab.wc.isFocused === "function" && tab.wc.isFocused()) return;
    this.suppressingFocusActivate = true;
    try {
      tab.wc.focus();
    } finally {
      this.suppressingFocusActivate = false;
    }
  }

  private focusShell(): void {
    if (!this.canFocusHost()) return;
    const shellWc = this.deps.getShellView()?.webContents;
    if (!shellWc || shellWc.isDestroyed()) return;
    if (typeof shellWc.isFocused === "function" && shellWc.isFocused()) return;
    shellWc.focus();
  }

  setLayout(next: BrowserViewportLayout): void {
    let effectiveNext = next;
    if (!next.visible || next.slots?.length !== 1) {
      this.pendingSingleSlotUid = null;
    } else if (this.pendingSingleSlotUid !== null) {
      const only = next.slots[0];
      const fresh = Date.now() - this.pendingSingleSlotAt <= STALE_SINGLE_SLOT_GUARD_MS;
      if (only?.tabUid === this.pendingSingleSlotUid || !fresh || !this.tabs.has(this.pendingSingleSlotUid)) {
        this.pendingSingleSlotUid = null;
      } else if (only) {
        // Stale pre-switch geometry arrived before renderer flushed `selectTab`: keep bounds
        // without flashing the mounted WebContentsView back to the previous tab.
        effectiveNext = { ...next, slots: [{ ...only, tabUid: this.pendingSingleSlotUid }] };
      }
    }
    if (this.pendingUserFocusUid !== null) {
      const targetUid = this.pendingUserFocusUid;
      const fresh = Date.now() - this.pendingUserFocusAt <= STALE_SINGLE_SLOT_GUARD_MS;
      const targetSlot = effectiveNext.slots?.find((s) => s.tabUid === targetUid);
      const targetWc = this.tabs.get(targetUid)?.wc;
      const wcStillFocused = Boolean(
        targetWc && !targetWc.isDestroyed() && (typeof targetWc.isFocused !== "function" || targetWc.isFocused()),
      );
      if (
        !effectiveNext.visible ||
        !fresh ||
        !targetSlot ||
        targetSlot.active ||
        effectiveNext.shellHasFocus ||
        !wcStillFocused
      ) {
        this.pendingUserFocusUid = null;
      } else if (effectiveNext.slots) {
        // Stale pre-activation layout (e.g. triggered by Layer 0 blur when clicking into a Layer 1
        // browser pane): keep the clicked browser slot active until Layer 0 flushes `activated`.
        effectiveNext = {
          ...effectiveNext,
          slots: effectiveNext.slots.map((s) => ({ ...s, active: s.tabUid === targetUid })),
        };
      }
    }
    const becameVisible = !this.layout.visible && effectiveNext.visible;
    const prevFocusTarget = this.activeBrowserFocusTarget(this.layout);
    this.layout = effectiveNext;
    // Never mutate `activeUid` from layout geometry (otherwise stale in-flight layouts oscillate with `browser:tabs`).
    const uidsToMaterialize = !effectiveNext.visible
      ? []
      : effectiveNext.slots && effectiveNext.slots.length > 0
        ? effectiveNext.slots.map((s) => s.tabUid)
        : becameVisible && this.activeUid !== null
          ? [this.activeUid]
          : [];
    let materialized = false;
    for (const uid of uidsToMaterialize) {
      const tab = this.tabs.get(uid);
      if (!tab || tab.wc) continue;
      this.materializeIfNeeded(tab);
      if (tab.uid === this.activeUid) this.notifyExtensionSelected(tab);
      materialized = true;
    }
    if (materialized) this.deps.onTabsChanged();
    this.syncMountedView();
    const nextFocusTarget = this.activeBrowserFocusTarget(effectiveNext);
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
    const out: CaptureTab[] = [];
    for (const tab of this.tabs.values()) {
      const wc = liveWc(tab);
      if (wc) out.push({ id: wc.id, title: wc.getTitle() || wc.getURL() || "Tab", url: wc.getURL(), wc });
    }
    return out;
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
      liveWc(tab)?.close();
    }
    this.tabs.clear();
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
    const wc = liveWc(tab);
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
      if (liveWc(tab)?.id === wcId) return tab.uid;
    }
    return null;
  }

  private ensureDevToolsAttached(tab: ManagedTab): boolean {
    const wc = liveWc(tab);
    if (!wc) return false;
    if (!tab.devtoolsView) {
      const dtView = createDockedDevToolsView(this.deps.onInputAction);
      tab.devtoolsView = dtView;
      wc.setDevToolsWebContents(dtView.webContents);
      wc.openDevTools({ mode: "detach", activate: true });
    }
    return true;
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

  private handleWindowOpen(tab: ManagedTab, details: HandlerDetails): Electron.WindowOpenHandlerResponse {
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
          frame: true,
          title: formatPopupTitle(details.url, ""),
          webPreferences: { session: this.sessionFor(tab.partition), sandbox: true, contextIsolation: true },
        },
      };
    }
    const host = this.deps.getHost();
    if (host)
      this.create(
        host,
        details.url,
        details.disposition !== "background-tab",
        true,
        tab.partition ?? BROWSER_PARTITION,
      );
    return { action: "deny" };
  }

  private wireTab(tab: ManagedTab, wc: WebContents): void {
    const useExt = this.usesDefaultExtensions(tab);
    const syncMeta = () => {
      if (!wc.isDestroyed()) {
        tab.url = wc.getURL() || tab.url;
        tab.title = wc.getTitle() || tab.title;
      }
      this.deps.onTabsChanged();
    };
    const applyZoom = (url: string) => {
      if (this.deps.zoom?.applyToWebContents(wc, url)) this.deps.onTabsChanged();
    };
    const recordVisit = (titleOnly: boolean) => {
      if (this.deps.shouldRecordVisit?.(tab) === false) return;
      this.deps.onVisit?.(tab.url, tab.title, titleOnly);
    };
    void wc.setVisualZoomLevelLimits(1, 5).catch(() => undefined);
    wireBeforeUnload(this.deps.getHost, wc);
    wireExternalRedirects(wc, this.deps.getHost);
    wc.setWindowOpenHandler((details) => this.handleWindowOpen(tab, details));
    wc.on("did-create-window", (childWin) => wirePopupOriginTitle(childWin, this.deps.getHost));
    wc.on("did-start-loading", () => {
      tab.crashed = false;
      syncMeta();
    });
    wc.on("did-stop-loading", syncMeta);
    wc.on("did-navigate-in-page", syncMeta);
    wc.on("page-title-updated", () => {
      syncMeta();
      recordVisit(true);
    });
    wc.on("did-navigate", () => {
      syncMeta();
      applyZoom(tab.url);
      recordVisit(false);
    });
    wc.on("did-finish-load", () => {
      if (!wc.isDestroyed()) applyZoom(wc.getURL() || tab.url);
    });
    wc.on("update-target-url", (_e, url) => {
      if (tab.uid === this.activeUid) this.deps.onTargetUrl?.(url);
    });
    wc.on("page-favicon-updated", (_e, favicons) => {
      tab.favicon = favicons[0] ?? "";
      this.deps.onTabsChanged();
    });
    wc.on("did-fail-load", (...args) => {
      const [, code, desc, validatedUrl, isMainFrame] = args;
      if (!isMainFrame || code === ERR_ABORTED || validatedUrl.startsWith("data:")) return;
      void wc.loadURL(buildLoadErrorUrl(validatedUrl, code, desc)).catch(() => undefined);
    });
    wc.on("found-in-page", (_e, res) => {
      this.deps.onFindResult?.({ activeMatchOrdinal: res.activeMatchOrdinal, matches: res.matches });
    });
    wc.on("enter-html-full-screen", () => {
      this.htmlFullscreen = true;
      this.syncMountedView();
    });
    wc.on("leave-html-full-screen", () => {
      this.htmlFullscreen = false;
      this.syncMountedView();
    });
    wc.on("audio-state-changed", () => this.deps.onTabsChanged());
    wc.on("render-process-gone", (_e, details) => {
      if (details.reason === "clean-exit") return;
      tab.crashed = true;
      this.deps.onTabsChanged();
    });
    wc.on("context-menu", (_e, params) => {
      const host = this.deps.getHost();
      if (!host) return;
      const extItems = useExt ? (this.deps.getExtensions()?.getContextMenuItems(wc, params) ?? []) : [];
      buildPageContextMenu(wc, params, extItems, {
        openTab: (url, active) => this.create(host, url, active, true, tab.partition ?? BROWSER_PARTITION),
        saveUrlAs: (url) => this.deps.onSaveUrlAs?.(wc, url),
        savePage: () =>
          this.deps.onSavePage ? this.deps.onSavePage() : this.deps.onInputAction?.({ kind: "save-page" }),
        printPage: () =>
          this.deps.onPrintPage ? this.deps.onPrintPage() : this.deps.onInputAction?.({ kind: "print" }),
        inspectElement: (x, y) => this.inspectElement(tab, x, y),
      }).popup({ window: host });
    });
    wc.on("devtools-closed", () => this.closeTabDevTools(tab));
    wc.on("before-input-event", (event, input) => {
      const action = matchBrowserInput(input);
      if (!action) return;
      if (action.kind !== "nav-if-not-editable" && action.kind !== "stop-load") event.preventDefault();
      this.deps.onInputAction?.(action);
    });
    wc.on("focus", () => {
      if (this.suppressingFocusActivate || !this.layout.visible) return;
      // Treat native Layer 1 WebContents focus as pane activation whenever this tab is mounted in
      // the active layout and either isn't the active tab (multi-browser split) or its slot wasn't
      // active yet (mixed split: e.g. Agent/Outliner/Terminal + Browser).
      const slots = this.layout.slots;
      const slot = slots?.find((s) => s.tabUid === tab.uid);
      if (!slot) return;
      const uidChanged = tab.uid !== this.activeUid;
      if (!uidChanged && slot.active) return;
      this.activeUid = tab.uid;
      this.pendingUserFocusUid = tab.uid;
      this.pendingUserFocusAt = Date.now();
      this.layout = {
        ...this.layout,
        slots: slots?.map((s) => ({ ...s, active: s.tabUid === tab.uid })),
      };
      if (uidChanged) {
        this.notifyExtensionSelected(tab);
        this.deps.onTabsChanged();
      }
      this.deps.onTabEvent?.({ kind: "activated", uid: tab.uid });
    });
    wc.once("destroyed", () => {
      if (tab.wc !== wc) return;
      if (useExt && !wc.isDestroyed()) this.withExtensionNotify((ext) => ext.removeTab(wc));
      this.finalizeRemoval(tab);
    });
  }

  private materializeIfNeeded(tab: ManagedTab): void {
    if (liveWc(tab)) return;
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
      this.deps.onTabClosed?.({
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
    if (liveWc(tab)) this.discard(tab.uid);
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
