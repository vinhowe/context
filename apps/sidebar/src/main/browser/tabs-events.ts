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
import type { BrowserFindResult, BrowserTabSummary } from "../../shared/browser-ipc.js";
import type { BrowserSiteInfo } from "../../shared/browser-overlay.js";
import type { ChromeImportBookmark } from "../../shared/chrome-import.js";
import { buildPageContextMenu, type TabContextTarget } from "./context-menu.js";
import { shouldForwardDevToolsAction } from "./devtools.js";
import { confirmExternalOpen, wireBeforeUnload } from "./dialogs.js";
import { buildLoadErrorUrl, formatPopupTitle, isExternalUrl, isPopupWindow, normalizeBrowserUrl } from "./helpers.js";
import type { SavedBrowserSession, SavedTabRecord } from "./session-store.js";
import { isCloseTabInput, isCloseWindowInput, matchBrowserInput, type BrowserInputAction } from "./shortcuts.js";

const ERR_ABORTED = -3;

export interface ManagedTab {
  id: number;
  readonly uid: string;
  view: WebContentsView | null;
  wc: WebContents | null;
  devtoolsView?: WebContentsView | null;
  url: string;
  title: string;
  favicon: string;
  pinnedUrl?: string;
  crashed?: boolean;
}

export interface TabEventCallbacks {
  readonly browserSession: Session;
  readonly getHost: () => BaseWindow | null;
  readonly getExtensions: () => ElectronChromeExtensions | null;
  readonly onTabsChanged: () => void;
  readonly onFindResult: (res: BrowserFindResult) => void;
  readonly onHtmlFullscreen: (on: boolean) => void;
  readonly onOpenUrl: (host: BaseWindow, url: string, active: boolean) => void;
  readonly onSaveUrlAs: (wc: WebContents, url: string) => void;
  readonly onSavePage: () => void;
  readonly onPrintPage: () => void;
  readonly onInspectElement: (tab: ManagedTab, x: number, y: number) => void;
  readonly onDevToolsClosed: (tab: ManagedTab) => void;
  readonly onInputAction: (action: BrowserInputAction) => void;
  readonly onVisit?: (url: string, title: string, titleOnly: boolean) => void;
  readonly onApplyZoom?: (wc: WebContents, url: string) => void;
  readonly onTargetUrl?: (tab: ManagedTab, url: string) => void;
  readonly onTabFocused?: (tab: ManagedTab) => void;
  readonly onDestroyed: (tab: ManagedTab, wc: WebContents) => void;
}

function pinSummaryFields(tab: ManagedTab): { readonly pinned: boolean; readonly pinnedUrl?: string } {
  return tab.pinnedUrl ? { pinned: true, pinnedUrl: tab.pinnedUrl } : { pinned: false };
}

export function summarizeTab(
  tab: ManagedTab,
  securityFor: (url: string) => BrowserSiteInfo["security"],
): BrowserTabSummary {
  const pinFields = pinSummaryFields(tab);
  const wc = tab.wc && !tab.wc.isDestroyed() ? tab.wc : null;
  if (!wc) {
    return {
      id: tab.id,
      uid: tab.uid,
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
    };
  }
  const url = wc.getURL() || tab.url;
  return {
    id: tab.id,
    uid: tab.uid,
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
  };
}

function handleTabWindowOpen(cb: TabEventCallbacks, details: HandlerDetails): Electron.WindowOpenHandlerResponse {
  if (isExternalUrl(details.url)) {
    void confirmExternalOpen(cb.getHost(), details.url);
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
        webPreferences: { session: cb.browserSession, sandbox: true, contextIsolation: true },
      },
    };
  }
  const host = cb.getHost();
  if (host) cb.onOpenUrl(host, details.url, details.disposition !== "background-tab");
  return { action: "deny" };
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

function wireNavigationEvents(tab: ManagedTab, wc: WebContents, cb: TabEventCallbacks): void {
  const syncMeta = () => {
    if (!wc.isDestroyed()) {
      tab.url = wc.getURL() || tab.url;
      tab.title = wc.getTitle() || tab.title;
    }
    cb.onTabsChanged();
  };
  wc.on("did-start-loading", () => {
    tab.crashed = false;
    syncMeta();
  });
  wc.on("did-stop-loading", syncMeta);
  wc.on("page-title-updated", () => {
    syncMeta();
    cb.onVisit?.(tab.url, tab.title, true);
  });
  wc.on("did-navigate", () => {
    syncMeta();
    cb.onApplyZoom?.(wc, tab.url);
    cb.onVisit?.(tab.url, tab.title, false);
  });
  wc.on("did-finish-load", () => {
    if (!wc.isDestroyed()) cb.onApplyZoom?.(wc, wc.getURL() || tab.url);
  });
  wc.on("did-navigate-in-page", syncMeta);
  wc.on("update-target-url", (_e, url) => cb.onTargetUrl?.(tab, url));
  wc.on("page-favicon-updated", (_e, favicons) => {
    tab.favicon = favicons[0] ?? "";
    cb.onTabsChanged();
  });
  wc.on("did-fail-load", (...args) => {
    const [, code, desc, validatedUrl, isMainFrame] = args;
    if (!isMainFrame || code === ERR_ABORTED || validatedUrl.startsWith("data:")) return;
    void wc.loadURL(buildLoadErrorUrl(validatedUrl, code, desc)).catch(() => undefined);
  });
}

export function wireTabWebContents(tab: ManagedTab, wc: WebContents, cb: TabEventCallbacks): void {
  void wc.setVisualZoomLevelLimits(1, 5).catch(() => undefined);
  wireBeforeUnload(cb.getHost, wc);
  wireNavigationEvents(tab, wc, cb);
  wc.on("found-in-page", (_e, res) => {
    cb.onFindResult({ activeMatchOrdinal: res.activeMatchOrdinal, matches: res.matches });
  });
  wc.on("enter-html-full-screen", () => cb.onHtmlFullscreen(true));
  wc.on("leave-html-full-screen", () => cb.onHtmlFullscreen(false));
  wireExternalRedirects(wc, cb.getHost);
  wc.setWindowOpenHandler((details) => handleTabWindowOpen(cb, details));
  wc.on("did-create-window", (childWin) => wirePopupOriginTitle(childWin, cb.getHost));
  wc.on("audio-state-changed", () => cb.onTabsChanged());
  wc.on("render-process-gone", (_e, details) => {
    if (details.reason === "clean-exit") return;
    tab.crashed = true;
    cb.onTabsChanged();
  });
  wc.on("context-menu", (_e, params) => {
    const host = cb.getHost();
    if (!host) return;
    const extItems = cb.getExtensions()?.getContextMenuItems(wc, params) ?? [];
    buildPageContextMenu(wc, params, extItems, {
      openTab: (url, active) => cb.onOpenUrl(host, url, active),
      saveUrlAs: (url) => cb.onSaveUrlAs(wc, url),
      savePage: cb.onSavePage,
      printPage: cb.onPrintPage,
      inspectElement: (x, y) => cb.onInspectElement(tab, x, y),
    }).popup({ window: host });
  });
  wc.on("devtools-closed", () => cb.onDevToolsClosed(tab));
  wc.on("before-input-event", (event, input) => {
    if (isCloseWindowInput(input)) {
      event.preventDefault();
      if (!input.isAutoRepeat) cb.getHost()?.close();
      return;
    }
    const action = matchBrowserInput(input);
    if (action) {
      if (action.kind !== "nav-if-not-editable" && action.kind !== "stop-load") event.preventDefault();
      cb.onInputAction(action);
      return;
    }
    if (isCloseTabInput(input)) event.preventDefault();
  });
  wc.on("focus", () => cb.onTabFocused?.(tab));
  wc.once("destroyed", () => cb.onDestroyed(tab, wc));
}

/** Standard web canvas color (matches Chrome/Safari) so pages without an explicit CSS background remain legible. */
export const BROWSER_PAGE_BACKGROUND = "#ffffff";

const devtoolsSurfaceColor = (): string => (nativeTheme.shouldUseDarkColors ? "#171717" : "#fafafa");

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
export function createDockedDevToolsView(onInputAction: (action: BrowserInputAction) => void): WebContentsView {
  const view = new WebContentsView({
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  const syncTheme = (): void => {
    if (!view.webContents.isDestroyed()) view.setBackgroundColor(devtoolsSurfaceColor());
  };
  syncTheme();
  nativeTheme.on("updated", syncTheme);
  view.webContents.once("destroyed", () => {
    nativeTheme.removeListener("updated", syncTheme);
  });
  view.webContents.on("before-input-event", (event, input) => {
    const action = matchBrowserInput(input);
    if (action && shouldForwardDevToolsAction(action)) {
      event.preventDefault();
      onInputAction(action);
      return;
    }
    if (isCloseTabInput(input)) event.preventDefault();
  });
  return view;
}

/** Close a custom DevTools WebContents after `devtools-closed` (Electron does not destroy it automatically). */
export function disposeDevToolsView(view: WebContentsView | null | undefined): void {
  if (!view) return;
  const wc = view.webContents;
  if (!wc.isDestroyed()) wc.close();
}

export function exportTabsSession(tabs: Iterable<ManagedTab>, activeId: number | null): SavedBrowserSession {
  const list = [...tabs];
  const activeIndex = list.findIndex((t) => t.id === activeId);
  const records: SavedTabRecord[] = list.map((t) => ({
    uid: t.uid,
    url: t.wc && !t.wc.isDestroyed() ? t.wc.getURL() || t.url : t.url,
    title: t.wc && !t.wc.isDestroyed() ? t.wc.getTitle() || t.title : t.title,
    favicon: t.favicon,
    ...(t.pinnedUrl ? { pinnedUrl: t.pinnedUrl } : {}),
  }));
  return { tabs: records, activeIndex };
}

export function buildTabContextTarget(tab: ManagedTab): TabContextTarget {
  const wc = tab.wc && !tab.wc.isDestroyed() ? tab.wc : null;
  return {
    id: tab.id,
    url: wc ? wc.getURL() || tab.url : tab.url,
    unloaded: !wc,
    muted: wc ? wc.isAudioMuted() : false,
    pinned: Boolean(tab.pinnedUrl),
    ...(tab.pinnedUrl ? { pinnedUrl: tab.pinnedUrl } : {}),
  };
}

function collectExistingTabUrls(tabs: Iterable<ManagedTab>): Set<string> {
  const existing = new Set<string>();
  for (const t of tabs) {
    const live = t.wc && !t.wc.isDestroyed() ? t.wc.getURL() || t.url : t.url;
    if (live) existing.add(normalizeBrowserUrl(live));
    if (t.pinnedUrl) existing.add(normalizeBrowserUrl(t.pinnedUrl));
  }
  return existing;
}

export function restoreLazyTabs(
  tabs: Map<number, ManagedTab>,
  saved: SavedBrowserSession,
  nextVirtualId: () => number,
): number | null {
  let chosenId: number | null = null;
  for (let i = 0; i < saved.tabs.length; i++) {
    const rec = saved.tabs[i];
    if (!rec) continue;
    const id = nextVirtualId();
    const uid = rec.uid && rec.uid.length > 0 ? rec.uid : randomUUID();
    tabs.set(id, {
      id,
      uid,
      view: null,
      wc: null,
      url: rec.url,
      title: rec.title,
      favicon: rec.favicon,
      ...(rec.pinnedUrl ? { pinnedUrl: rec.pinnedUrl } : {}),
    });
    if (i === saved.activeIndex) chosenId = id;
  }
  return chosenId;
}

export function reorderPinnedTabsFirst(tabs: Map<number, ManagedTab>): void {
  const entries = [...tabs.entries()];
  const pinned = entries.filter(([, t]) => Boolean(t.pinnedUrl));
  const unpinned = entries.filter(([, t]) => !t.pinnedUrl);
  tabs.clear();
  for (const [k, v] of [...pinned, ...unpinned]) tabs.set(k, v);
}

export function findManagedTabByRef(
  tabs: ReadonlyMap<number, ManagedTab>,
  ref: { readonly tabId: number; readonly tabUid?: string },
): ManagedTab | undefined {
  if (ref.tabUid) {
    for (const tab of tabs.values()) {
      if (tab.uid === ref.tabUid) return tab;
    }
  }
  return tabs.get(ref.tabId);
}

export function listCaptureableTabs(
  tabs: Iterable<ManagedTab>,
): { id: number; title: string; url: string; wc: WebContents }[] {
  const out: { id: number; title: string; url: string; wc: WebContents }[] = [];
  for (const tab of tabs) {
    if (!tab.wc || tab.wc.isDestroyed()) continue;
    out.push({ id: tab.id, title: tab.wc.getTitle() || tab.wc.getURL() || "Tab", url: tab.wc.getURL(), wc: tab.wc });
  }
  return out;
}

/** Add Chrome bookmarks as unloaded tabs (pinned or regular), skipping URLs already present in the pool. */
export function appendBookmarkTabs(
  tabs: Map<number, ManagedTab>,
  items: readonly ChromeImportBookmark[],
  mode: "pin" | "tabs",
  nextVirtualId: () => number,
): { imported: number; skipped: number } {
  const existing = collectExistingTabUrls(tabs.values());
  let imported = 0;
  let skipped = 0;
  for (const item of items) {
    const normalized = normalizeBrowserUrl(item.url);
    if (existing.has(normalized)) {
      skipped += 1;
      continue;
    }
    existing.add(normalized);
    const id = nextVirtualId();
    tabs.set(id, {
      id,
      uid: randomUUID(),
      view: null,
      wc: null,
      url: normalized,
      title: item.title || normalized,
      favicon: "",
      ...(mode === "pin" ? { pinnedUrl: normalized } : {}),
    });
    imported += 1;
  }
  return { imported, skipped };
}
