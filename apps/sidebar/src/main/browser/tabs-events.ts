import type { BrowserWindow, HandlerDetails, Session, WebContents, WebContentsView } from "electron";
import type { ElectronChromeExtensions } from "electron-chrome-extensions";
import type { BrowserFindResult, BrowserTabSummary } from "../../shared/browser-ipc.js";
import type { BrowserSiteInfo } from "../../shared/browser-overlay.js";
import { confirmExternalOpen, isExternalUrl, wireBeforeUnload } from "./dialogs.js";
import { buildContextMenu, buildLoadErrorUrl, formatPopupTitle, isPopupWindow } from "./helpers.js";

const ERR_ABORTED = -3;

export interface ManagedTab {
  id: number;
  view: WebContentsView | null;
  wc: WebContents | null;
  url: string;
  title: string;
  favicon: string;
}

export interface TabEventCallbacks {
  readonly browserSession: Session;
  readonly getHost: () => BrowserWindow | null;
  readonly getExtensions: () => ElectronChromeExtensions | null;
  readonly onTabsChanged: () => void;
  readonly onFindResult: (res: BrowserFindResult) => void;
  readonly onHtmlFullscreen: (on: boolean) => void;
  readonly onOpenUrl: (host: BrowserWindow, url: string) => void;
  readonly onDestroyed: (tab: ManagedTab, wc: WebContents) => void;
}

export function summarizeTab(
  tab: ManagedTab,
  securityFor: (url: string) => BrowserSiteInfo["security"],
): BrowserTabSummary {
  const wc = tab.wc && !tab.wc.isDestroyed() ? tab.wc : null;
  if (!wc) {
    return {
      id: tab.id,
      title: tab.title || tab.url || "New Tab",
      url: tab.url,
      loading: false,
      unloaded: true,
      canGoBack: false,
      canGoForward: false,
      zoom: 100,
      favicon: tab.favicon,
      security: securityFor(tab.url),
    };
  }
  const url = wc.getURL() || tab.url;
  return {
    id: tab.id,
    title: wc.getTitle() || url || "New Tab",
    url,
    loading: wc.isLoading(),
    unloaded: false,
    canGoBack: wc.navigationHistory.canGoBack(),
    canGoForward: wc.navigationHistory.canGoForward(),
    zoom: Math.round(wc.getZoomFactor() * 100),
    favicon: tab.favicon,
    security: securityFor(url),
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
  if (host) cb.onOpenUrl(host, details.url);
  return { action: "deny" };
}

function wirePopupOriginTitle(childWin: BrowserWindow): void {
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
  wc.on("did-start-loading", syncMeta);
  wc.on("did-stop-loading", syncMeta);
  wc.on("page-title-updated", syncMeta);
  wc.on("did-navigate", syncMeta);
  wc.on("did-navigate-in-page", syncMeta);
  wc.on("page-favicon-updated", (_e, favicons) => {
    tab.favicon = favicons[0] ?? "";
    cb.onTabsChanged();
  });
  wc.on("did-fail-load", (...args) => {
    const [, code, desc, validatedUrl, isMainFrame] = args;
    if (!isMainFrame || code === ERR_ABORTED || validatedUrl.startsWith("data:")) return;
    void wc.loadURL(buildLoadErrorUrl(validatedUrl, code, desc));
  });
}

export function wireTabWebContents(tab: ManagedTab, wc: WebContents, cb: TabEventCallbacks): void {
  void wc.setVisualZoomLevelLimits(1, 5);
  wireBeforeUnload(cb.getHost, wc);
  wireNavigationEvents(tab, wc, cb);
  wc.on("found-in-page", (_e, res) => {
    cb.onFindResult({ activeMatchOrdinal: res.activeMatchOrdinal, matches: res.matches });
  });
  wc.on("enter-html-full-screen", () => cb.onHtmlFullscreen(true));
  wc.on("leave-html-full-screen", () => cb.onHtmlFullscreen(false));
  wc.on("will-navigate", (e, url) => {
    if (!isExternalUrl(url)) return;
    e.preventDefault();
    void confirmExternalOpen(cb.getHost(), url);
  });
  wc.setWindowOpenHandler((details) => handleTabWindowOpen(cb, details));
  wc.on("did-create-window", wirePopupOriginTitle);
  wc.on("context-menu", (_e, params) => {
    const host = cb.getHost();
    if (!host) return;
    const extItems = cb.getExtensions()?.getContextMenuItems(wc, params) ?? [];
    buildContextMenu(wc, params, extItems, (url) => cb.onOpenUrl(host, url)).popup({ window: host });
  });
  wc.once("destroyed", () => cb.onDestroyed(tab, wc));
}
