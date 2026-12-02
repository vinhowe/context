import {
  WebContentsView,
  type BaseWindow,
  type BrowserWindow,
  type HandlerDetails,
  type Session,
  type WebContents,
} from "electron";
import type { ElectronChromeExtensions } from "electron-chrome-extensions";
import type { BrowserFindResult, BrowserTabSummary, BrowserViewportLayout } from "../../shared/browser-ipc.js";
import type { BrowserSiteInfo } from "../../shared/browser-overlay.js";
import { confirmExternalOpen, isExternalUrl, wireBeforeUnload } from "./dialogs.js";
import { buildContextMenu, buildLoadErrorUrl, formatPopupTitle, isPopupWindow } from "./helpers.js";
import type { SavedBrowserSession, SavedTabRecord } from "./session-store.js";
import { matchBrowserInput, type BrowserInputAction } from "./shortcuts.js";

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
  readonly getHost: () => BaseWindow | null;
  readonly getExtensions: () => ElectronChromeExtensions | null;
  readonly onTabsChanged: () => void;
  readonly onFindResult: (res: BrowserFindResult) => void;
  readonly onHtmlFullscreen: (on: boolean) => void;
  readonly onOpenUrl: (host: BaseWindow, url: string) => void;
  readonly onInputAction: (action: BrowserInputAction) => void;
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
  wc.on("before-input-event", (event, input) => {
    const action = matchBrowserInput(input);
    if (!action) return;
    event.preventDefault();
    cb.onInputAction(action);
  });
  wc.once("destroyed", () => cb.onDestroyed(tab, wc));
}

const MAX_BACKDROP_WIDTH = 1440;
const BACKDROP_JPEG_QUALITY = 70;

export async function captureWebContentsBackdrop(wc: WebContents | null): Promise<string | null> {
  if (!wc) return null;
  try {
    const raw = await wc.capturePage();
    if (raw.isEmpty()) return null;
    const { width } = raw.getSize();
    const img = width > MAX_BACKDROP_WIDTH ? raw.resize({ width: Math.round(width / 2), quality: "good" }) : raw;
    return `data:image/jpeg;base64,${img.toJPEG(BACKDROP_JPEG_QUALITY).toString("base64")}`;
  } catch {
    return null;
  }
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
  return { view, wc: view.webContents };
}

export function computeTabBounds(
  layout: BrowserViewportLayout,
  hostBounds: { readonly width: number; readonly height: number },
  htmlFullscreen: boolean,
): Electron.Rectangle {
  if (htmlFullscreen) return { x: 0, y: 0, width: hostBounds.width, height: hostBounds.height };
  return {
    x: Math.round(layout.x),
    y: Math.round(layout.y),
    width: Math.max(0, Math.round(hostBounds.width - layout.x - layout.rightInset)),
    height: Math.max(0, Math.round(hostBounds.height - layout.y - layout.bottomInset)),
  };
}

export function exportTabsSession(tabs: Iterable<ManagedTab>, activeId: number | null): SavedBrowserSession {
  const list = [...tabs];
  const activeIndex = list.findIndex((t) => t.id === activeId);
  const records: SavedTabRecord[] = list.map((t) => ({
    url: t.wc && !t.wc.isDestroyed() ? t.wc.getURL() || t.url : t.url,
    title: t.wc && !t.wc.isDestroyed() ? t.wc.getTitle() || t.title : t.title,
    favicon: t.favicon,
  }));
  return { tabs: records, activeIndex };
}
