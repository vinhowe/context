import { ipcMain } from "electron";
import type { BrowserCommands, BrowserRequests } from "../../shared/browser-ipc.js";
import { registerIpcHandlers, type IpcHandlerMap } from "../ipc.js";
import { applyNavAction, savePageWithDialog, savePdfToDownloads } from "./actions.js";
import { setAsDefaultWebBrowser } from "./default-browser.js";
import type { BrowserManager } from "./manager.js";
import { fetchSearchSuggestions } from "./search-suggest.js";

const ifStr = (v: unknown, fn: (s: string) => void): void => {
  if (typeof v === "string") fn(v);
};

export function registerBrowserIpc(browser: BrowserManager): void {
  const ext = browser.extensions;
  const core = {
    "browser:state": () => (browser.ensureHost(), browser.snapshot()),
    "browser:new-tab": (url, opts) => (
      browser.ensureHost(),
      browser.createTab(typeof url === "string" ? url : undefined, true, false, opts?.partition)
    ),
    "browser:set-tab-partition": (uids, partition) => {
      if (Array.isArray(uids) && typeof partition === "string") {
        browser.setTabPartition(
          uids.filter((u): u is string => typeof u === "string"),
          partition,
        );
      }
    },
    "browser:set-private-tabs": (uids) => {
      if (Array.isArray(uids)) browser.setPrivateTabUids(uids.filter((u): u is string => typeof u === "string"));
    },
    "browser:clear-partition-data": (partition) =>
      typeof partition === "string" ? browser.clearPartitionData(partition) : { ok: false, error: "Invalid partition" },
    "browser:select-tab": (uid) => ifStr(uid, (s) => browser.pool.select(s)),
    "browser:close-tab": (uid) => ifStr(uid, (s) => browser.pool.close(s)),
    "browser:reopen-tab": () => browser.reopenClosedTab(),
    "browser:discard-tab": (uid) => ifStr(uid, (s) => browser.pool.discard(s)),
    "browser:toggle-mute": (uid) => ifStr(uid, (s) => browser.pool.toggleMute(s)),
    "browser:toggle-pin-tab": (uid) => ifStr(uid, (s) => browser.pool.togglePin(s)),
    "browser:reset-pinned-tab": (uid) => ifStr(uid, (s) => browser.pool.resetPinnedUrl(s)),
    "browser:duplicate-tab": (uid) => (typeof uid === "string" ? browser.duplicateTab(uid) : null),
    "browser:tab-menu": (uid) => ifStr(uid, (s) => browser.showTabMenu(s)),
    "browser:history-menu": (dir) => browser.showHistoryMenu(dir),
    "browser:selection-text": () => browser.selectionText(),
    "browser:step-tab": (delta) => browser.pool.step(delta),
    "browser:jump-tab": (index) => {
      if (typeof index === "number") browser.pool.jumpToIndex(index);
    },
    "browser:navigate": (input) => ifStr(input, (s) => browser.navigate(s)),
    "browser:nav": (action) => applyNavAction(browser.pool.activeWebContents(), action),
    "browser:zoom": (delta) => browser.pool.setZoom(delta),
    "browser:find": (text, forward, findNext) => browser.findInPage(text, forward, findNext),
    "browser:stop-find": () => browser.stopFindInPage(),
    "browser:print": () => browser.pool.activeWebContents()?.print(),
    "browser:save-page": () => savePageWithDialog(browser.ensureHost(), browser.pool.activeWebContents()),
    "browser:save-pdf": () => savePdfToDownloads(browser.pool.activeWebContents(), browser.downloads),
    "browser:copy-url": () => browser.copyActiveUrl(),
    "browser:devtools": () => browser.pool.toggleDevTools(),
    "browser:download-action": (id, action) => browser.downloads.act(id, action),
    "browser:clear-downloads": () => browser.downloads.clearFinished(),
    "browser:open-overlay": (kind, anchor) => {
      browser.ensureHost();
      browser.overlays.openAnchored(kind, anchor);
    },
    "browser:close-overlay": () => browser.overlays.close(),
    "browser:overlay-state": () => browser.overlays.state(),
    "browser:overlay-action": (action) => browser.overlays.handleAction(action),
    "browser:ext-clear-logs": (id) => ext.clearLogs(id),
    "browser:set-default-browser": () => setAsDefaultWebBrowser(),
    "browser:history-search": (query, limit) => (typeof query === "string" ? browser.history.search(query, limit) : []),
    "browser:history-list": (query, limit) => browser.history.list(typeof query === "string" ? query : "", limit),
    "browser:history-delete": (url) => ifStr(url, (s) => browser.history.deleteEntry(s)),
    "browser:history-clear": (sinceMs) => {
      if (typeof sinceMs === "number") browser.history.clearSince(sinceMs);
    },
    "browser:open-history": () => browser.openHistory(),
    "browser:open-nav-offset": (offset) => browser.openNavOffset(offset),
    "browser:view-source": () => browser.viewSource(),
    "browser:suggest": (query) => (typeof query === "string" ? fetchSearchSuggestions(query) : []),
    "browser:chrome-profiles": () => browser.listChromeProfiles(),
    "browser:open-chrome-import": () => browser.openChromeImport(),
  } satisfies Partial<IpcHandlerMap<BrowserRequests>>;

  const ready = {
    "browser:ext-load-unpacked": () => ext.loadUnpacked(browser.ensureHost()),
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
    "browser:chrome-preview": (profileId) =>
      typeof profileId === "string" ? browser.previewChromeProfile(profileId) : null,
    "browser:chrome-import": (req) => browser.importFromChrome(req),
  } satisfies Partial<IpcHandlerMap<BrowserRequests>>;

  // Compile-time exhaustiveness check: every BrowserRequests channel must be in `core` or `ready`.
  const allRegistered: IpcHandlerMap<BrowserRequests> = { ...core, ...ready };
  if (Object.keys(allRegistered).length === 0) return;

  registerIpcHandlers<BrowserRequests>(core);
  registerIpcHandlers<BrowserRequests>(ready, { before: () => browser.ensureReady() });
  ipcMain.on("browser:layout", (_e, layout: BrowserCommands["browser:layout"][0]) => {
    browser.ensureHost();
    browser.setLayout(layout);
  });
}
