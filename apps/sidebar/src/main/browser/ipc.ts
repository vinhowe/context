import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from "electron";
import type { BrowserCommands, BrowserRequests } from "../../shared/browser-ipc.js";
import type { BrowserManager } from "./manager.js";

/** Typed IPC request handler enforcing the exact BrowserRequests contract at compile time. */
function answerBrowser<K extends keyof BrowserRequests>(
  channel: K,
  fn: (
    event: IpcMainInvokeEvent,
    ...args: BrowserRequests[K]["args"]
  ) => BrowserRequests[K]["result"] | Promise<BrowserRequests[K]["result"]>,
): void {
  ipcMain.handle(channel, (event, ...args: unknown[]) => fn(event, ...(args as BrowserRequests[K]["args"])));
}

function obeyBrowser<K extends keyof BrowserCommands>(
  channel: K,
  fn: (event: Electron.IpcMainEvent, ...args: BrowserCommands[K]) => void,
): void {
  ipcMain.on(channel, (event, ...args: unknown[]) => fn(event, ...(args as BrowserCommands[K])));
}

function attachFromSender(browser: BrowserManager, sender: Electron.WebContents): BrowserWindow | null {
  const win = BrowserWindow.fromWebContents(sender);
  if (win instanceof BrowserWindow) {
    browser.attachHost(win);
    return win;
  }
  return null;
}

function registerTabIpc(browser: BrowserManager): void {
  answerBrowser("browser:state", (e) => {
    attachFromSender(browser, e.sender);
    return browser.snapshot();
  });
  answerBrowser("browser:new-tab", async (e, url) => {
    attachFromSender(browser, e.sender);
    return browser.createTab(typeof url === "string" ? url : undefined, true);
  });
  answerBrowser("browser:select-tab", (_e, id) => {
    if (typeof id === "number") browser.pool.select(id);
    return undefined;
  });
  answerBrowser("browser:close-tab", (_e, id) => {
    if (typeof id === "number") browser.pool.close(id);
    return undefined;
  });
  answerBrowser("browser:reopen-tab", () => browser.reopenClosedTab());
  answerBrowser("browser:discard-tab", (_e, id) => {
    if (typeof id === "number") browser.pool.discard(id);
    return undefined;
  });
  answerBrowser("browser:step-tab", (_e, delta) => {
    browser.stepTab(delta);
    return undefined;
  });
  answerBrowser("browser:jump-tab", (_e, index) => {
    if (typeof index === "number") browser.jumpTab(index);
    return undefined;
  });
  answerBrowser("browser:navigate", (_e, input) => {
    if (typeof input === "string") browser.navigate(input);
    return undefined;
  });
  answerBrowser("browser:nav", (_e, action) => {
    browser.navAction(action);
    return undefined;
  });
  answerBrowser("browser:zoom", (_e, delta) => {
    browser.setZoom(delta);
    return undefined;
  });
  obeyBrowser("browser:layout", (e, layout) => {
    attachFromSender(browser, e.sender);
    browser.pool.setLayout(layout);
  });
}

function registerPageUtilityIpc(browser: BrowserManager): void {
  answerBrowser("browser:find", (_e, text, forward, findNext) => {
    browser.findInPage(text, forward, findNext);
    return undefined;
  });
  answerBrowser("browser:stop-find", () => {
    browser.stopFindInPage();
    return undefined;
  });
  answerBrowser("browser:print", () => {
    browser.printActive();
    return undefined;
  });
  answerBrowser("browser:save-page", () => browser.saveActivePage());
  answerBrowser("browser:save-pdf", () => browser.saveActivePdf());
  answerBrowser("browser:copy-url", () => browser.copyActiveUrl());
  answerBrowser("browser:devtools", () => {
    browser.toggleDevTools();
    return undefined;
  });
  answerBrowser("browser:capture-backdrop", () => browser.pool.captureActiveBackdrop());
  answerBrowser("browser:download-action", (_e, id, action) => {
    browser.downloads.act(id, action);
    return undefined;
  });
  answerBrowser("browser:clear-downloads", () => {
    browser.downloads.clearFinished();
    return undefined;
  });
}

function registerOverlayIpc(browser: BrowserManager): void {
  answerBrowser("browser:open-overlay", (e, kind, anchor) => {
    attachFromSender(browser, e.sender);
    browser.overlays.openAnchored(kind, anchor);
    return undefined;
  });
  answerBrowser("browser:close-overlay", () => {
    browser.overlays.close();
    return undefined;
  });
  answerBrowser("browser:overlay-state", () => browser.overlays.payload());
  answerBrowser("browser:overlay-action", (_e, action) => {
    browser.overlays.handleAction(action);
    return undefined;
  });
}

function registerExtensionIpc(browser: BrowserManager): void {
  answerBrowser("browser:ext-load-unpacked", async (e) => {
    await browser.ensureReady();
    const win = BrowserWindow.fromWebContents(e.sender);
    return browser.extensions.loadUnpacked(win instanceof BrowserWindow ? win : null);
  });
  answerBrowser("browser:ext-reload", async (_e, id) => {
    await browser.ensureReady();
    return browser.extensions.reloadExtension(id);
  });
  answerBrowser("browser:ext-remove", async (_e, id) => {
    await browser.ensureReady();
    return browser.extensions.removeExtension(id);
  });
  answerBrowser("browser:ext-toggle", async (_e, id, enabled) => {
    await browser.ensureReady();
    return browser.extensions.toggleExtension(id, enabled);
  });
  answerBrowser("browser:ext-watch", async (_e, id, watching) => {
    await browser.ensureReady();
    return browser.extensions.watchExtension(id, watching);
  });
  answerBrowser("browser:ext-install-id", async (_e, input) => {
    await browser.ensureReady();
    return browser.extensions.installByIdOrUrl(input);
  });
  answerBrowser("browser:ext-start-sw", async (_e, id) => {
    await browser.ensureReady();
    return browser.extensions.startServiceWorker(id);
  });
  answerBrowser("browser:ext-inspect-sw", async (_e, id) => {
    await browser.ensureReady();
    return browser.extensions.inspectServiceWorker(id);
  });
  answerBrowser("browser:ext-open-options", async (_e, id) => {
    await browser.ensureReady();
    return browser.extensions.openOptions(id);
  });
  answerBrowser("browser:ext-open-popup", async (_e, id, devtools) => {
    await browser.ensureReady();
    return browser.extensions.openPopupWindow(id, devtools === true);
  });
  answerBrowser("browser:ext-reveal-path", async (_e, id) => {
    await browser.ensureReady();
    return browser.extensions.revealPath(id);
  });
  answerBrowser("browser:ext-clear-logs", (_e, id) => {
    browser.extensions.clearLogs(id);
    return undefined;
  });
}

export function registerBrowserIpc(browser: BrowserManager): void {
  registerTabIpc(browser);
  registerPageUtilityIpc(browser);
  registerOverlayIpc(browser);
  registerExtensionIpc(browser);
}
