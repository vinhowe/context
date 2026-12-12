import { ipcMain } from "electron";
import type { BrowserCommands, BrowserRequests } from "../../shared/browser-ipc.js";
import { applyNavAction, savePageWithDialog, savePdfToDownloads } from "./actions.js";
import { setAsDefaultWebBrowser } from "./default-browser.js";
import type { BrowserManager } from "./manager.js";
import { fetchSearchSuggestions } from "./search-suggest.js";

type BrowserHandler<K extends keyof BrowserRequests> = (
  ...args: BrowserRequests[K]["args"]
) =>
  | (BrowserRequests[K]["result"] extends undefined ? void : BrowserRequests[K]["result"])
  | Promise<BrowserRequests[K]["result"]>;

type ExtReadyChannel =
  | "browser:ext-load-unpacked"
  | "browser:ext-reload"
  | "browser:ext-remove"
  | "browser:ext-toggle"
  | "browser:ext-watch"
  | "browser:ext-install-id"
  | "browser:ext-start-sw"
  | "browser:ext-inspect-sw"
  | "browser:ext-open-options"
  | "browser:ext-open-popup"
  | "browser:ext-reveal-path"
  | "browser:chrome-preview"
  | "browser:chrome-import";

type PageChannel =
  | "browser:nav"
  | "browser:zoom"
  | "browser:find"
  | "browser:stop-find"
  | "browser:print"
  | "browser:save-page"
  | "browser:save-pdf"
  | "browser:copy-url"
  | "browser:devtools"
  | "browser:download-action"
  | "browser:clear-downloads"
  | "browser:open-overlay"
  | "browser:close-overlay"
  | "browser:overlay-state"
  | "browser:overlay-action"
  | "browser:ext-clear-logs"
  | "browser:set-default-browser"
  | "browser:history-search"
  | "browser:history-list"
  | "browser:history-delete"
  | "browser:history-clear"
  | "browser:open-history"
  | "browser:open-nav-offset"
  | "browser:view-source"
  | "browser:suggest"
  | "browser:chrome-profiles"
  | "browser:open-chrome-import";

type TabChannel = Exclude<keyof BrowserRequests, ExtReadyChannel | PageChannel>;

function buildTabHandlers(b: BrowserManager): { [K in TabChannel]: BrowserHandler<K> } {
  return {
    "browser:state": () => (b.ensureHost(), b.snapshot()),
    "browser:new-tab": (url, opts) => (
      b.ensureHost(),
      b.createTab(typeof url === "string" ? url : undefined, true, false, opts?.partition)
    ),
    "browser:set-tab-partition": (uids, partition) => {
      if (Array.isArray(uids) && typeof partition === "string") {
        b.setTabPartition(
          uids.filter((u): u is string => typeof u === "string"),
          partition,
        );
      }
    },
    "browser:set-private-tabs": (uids) => {
      if (Array.isArray(uids)) b.setPrivateTabUids(uids.filter((u): u is string => typeof u === "string"));
    },
    "browser:clear-partition-data": (partition) =>
      typeof partition === "string" ? b.clearPartitionData(partition) : { ok: false, error: "Invalid partition" },
    "browser:select-tab": (uid) => {
      if (typeof uid === "string") b.pool.select(uid);
    },
    "browser:close-tab": (uid) => {
      if (typeof uid === "string") b.pool.close(uid);
    },
    "browser:reopen-tab": () => b.reopenClosedTab(),
    "browser:discard-tab": (uid) => {
      if (typeof uid === "string") b.pool.discard(uid);
    },
    "browser:toggle-mute": (uid) => {
      if (typeof uid === "string") b.pool.toggleMute(uid);
    },
    "browser:toggle-pin-tab": (uid) => {
      if (typeof uid === "string") b.pool.togglePin(uid);
    },
    "browser:reset-pinned-tab": (uid) => {
      if (typeof uid === "string") b.pool.resetPinnedUrl(uid);
    },
    "browser:duplicate-tab": (uid) => (typeof uid === "string" ? b.duplicateTab(uid) : null),
    "browser:tab-menu": (uid) => {
      if (typeof uid === "string") b.showTabMenu(uid);
    },
    "browser:history-menu": (dir) => b.showHistoryMenu(dir),
    "browser:selection-text": () => b.selectionText(),
    "browser:step-tab": (delta) => b.pool.step(delta),
    "browser:jump-tab": (index) => {
      if (typeof index === "number") b.pool.jumpToIndex(index);
    },
    "browser:navigate": (input) => {
      if (typeof input === "string") b.navigate(input);
    },
  };
}

function buildPageHandlers(b: BrowserManager): { [K in PageChannel]: BrowserHandler<K> } {
  return {
    "browser:nav": (action) => applyNavAction(b.pool.activeWebContents(), action),
    "browser:zoom": (delta) => b.pool.setZoom(delta),
    "browser:find": (text, forward, findNext) => b.findInPage(text, forward, findNext),
    "browser:stop-find": () => b.stopFindInPage(),
    "browser:print": () => b.pool.activeWebContents()?.print(),
    "browser:save-page": () => savePageWithDialog(b.ensureHost(), b.pool.activeWebContents()),
    "browser:save-pdf": () => savePdfToDownloads(b.pool.activeWebContents(), b.downloads),
    "browser:copy-url": () => b.copyActiveUrl(),
    "browser:devtools": () => b.pool.toggleDevTools(),
    "browser:download-action": (id, action) => b.downloads.act(id, action),
    "browser:clear-downloads": () => b.downloads.clearFinished(),
    "browser:open-overlay": (kind, anchor) => {
      b.ensureHost();
      b.overlays.openAnchored(kind, anchor);
    },
    "browser:close-overlay": () => b.overlays.close(),
    "browser:overlay-state": () => b.overlays.state(),
    "browser:overlay-action": (action) => b.overlays.handleAction(action),
    "browser:ext-clear-logs": (id) => b.extensions.clearLogs(id),
    "browser:set-default-browser": () => setAsDefaultWebBrowser(),
    "browser:history-search": (query, limit) => (typeof query === "string" ? b.history.search(query, limit) : []),
    "browser:history-list": (query, limit) => b.history.list(typeof query === "string" ? query : "", limit),
    "browser:history-delete": (url) => {
      if (typeof url === "string") b.history.deleteEntry(url);
    },
    "browser:history-clear": (sinceMs) => {
      if (typeof sinceMs === "number") b.history.clearSince(sinceMs);
    },
    "browser:open-history": () => b.openHistory(),
    "browser:open-nav-offset": (offset) => b.openNavOffset(offset),
    "browser:view-source": () => b.viewSource(),
    "browser:suggest": (query) => (typeof query === "string" ? fetchSearchSuggestions(query) : []),
    "browser:chrome-profiles": () => b.listChromeProfiles(),
    "browser:open-chrome-import": () => b.openChromeImport(),
  };
}

function buildExtHandlers(b: BrowserManager): { [K in ExtReadyChannel]: BrowserHandler<K> } {
  const ext = b.extensions;
  return {
    "browser:ext-load-unpacked": () => ext.loadUnpacked(b.ensureHost()),
    "browser:ext-reload": (id) => ext.reloadExtension(id),
    "browser:ext-remove": (id) => ext.removeExtension(id),
    "browser:ext-toggle": (id, enabled) => ext.toggleExtension(id, enabled),
    "browser:ext-watch": (id, watching) => ext.watchExtension(id, watching),
    "browser:ext-install-id": (input) => ext.installByIdOrUrl(input),
    "browser:ext-start-sw": (id) => ext.startServiceWorker(id),
    "browser:ext-inspect-sw": (id) => ext.inspectServiceWorker(id),
    "browser:ext-open-options": (id) => ext.openOptions(id),
    "browser:ext-open-popup": (id, devtools) => ext.openPopupWindow(id, devtools === true),
    "browser:ext-reveal-path": (id) => ext.revealPath(id),
    "browser:chrome-preview": (profileId) => (typeof profileId === "string" ? b.previewChromeProfile(profileId) : null),
    "browser:chrome-import": (req) => b.importFromChrome(req),
  };
}

export function registerBrowserIpc(browser: BrowserManager): void {
  const coreHandlers = { ...buildTabHandlers(browser), ...buildPageHandlers(browser) };
  for (const [ch, fn] of Object.entries(coreHandlers)) {
    ipcMain.handle(ch, (_e, ...args: unknown[]) => (fn as (...a: unknown[]) => unknown)(...args));
  }
  for (const [ch, fn] of Object.entries(buildExtHandlers(browser))) {
    ipcMain.handle(ch, async (_e, ...args: unknown[]) => {
      await browser.ensureReady();
      return (fn as (...a: unknown[]) => unknown)(...args);
    });
  }
  ipcMain.on("browser:layout", (_e, layout: BrowserCommands["browser:layout"][0]) => {
    browser.ensureHost();
    browser.setLayout(layout);
  });
}
