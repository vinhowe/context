import { BrowserWindow, ipcMain } from "electron";
import type { BrowserDownloadAction, BrowserViewportLayout } from "../../shared/browser-ipc.js";
import type { BrowserManager } from "./manager.js";

function isDownloadAction(value: unknown): value is BrowserDownloadAction {
  return value === "pause" || value === "resume" || value === "cancel" || value === "open" || value === "reveal";
}

function isViewportLayout(value: unknown): value is BrowserViewportLayout {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.x === "number" &&
    typeof v.y === "number" &&
    typeof v.width === "number" &&
    typeof v.height === "number" &&
    typeof v.visible === "boolean"
  );
}

function registerTabIpc(browser: BrowserManager): void {
  ipcMain.handle("browser:state", async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (win instanceof BrowserWindow) browser.attachHost(win);
    await browser.ensureReady();
    return browser.snapshot();
  });
  ipcMain.handle("browser:new-tab", async (e, url: unknown) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (win instanceof BrowserWindow) browser.attachHost(win);
    return browser.createTab(typeof url === "string" ? url : undefined, true);
  });
  ipcMain.handle("browser:select-tab", (_e, id: unknown) => {
    if (typeof id === "number") browser.selectTab(id);
  });
  ipcMain.handle("browser:close-tab", (_e, id: unknown) => {
    if (typeof id === "number") browser.closeTab(id);
  });
  ipcMain.handle("browser:navigate", (_e, input: unknown) => {
    if (typeof input === "string") browser.navigate(input);
  });
  ipcMain.handle("browser:nav", (_e, action: unknown) => {
    if (action === "back" || action === "forward" || action === "reload" || action === "stop") {
      browser.navAction(action);
    }
  });
  ipcMain.handle("browser:zoom", (_e, delta: unknown) => {
    if (delta === "in" || delta === "out" || delta === "reset") browser.setZoom(delta);
  });
  ipcMain.handle("browser:find", (_e, text: unknown, forward: unknown, findNext: unknown) => {
    if (typeof text === "string") browser.findInPage(text, forward !== false, findNext === true);
  });
  ipcMain.handle("browser:stop-find", () => browser.stopFindInPage());
  ipcMain.handle("browser:print", () => browser.printActive());
  ipcMain.handle("browser:save-pdf", () => browser.saveActivePdf());
  ipcMain.handle("browser:devtools", () => browser.toggleDevTools());
  ipcMain.handle("browser:download-action", (_e, id: unknown, action: unknown) => {
    if (typeof id === "string" && isDownloadAction(action)) browser.downloads.act(id, action);
  });
  ipcMain.handle("browser:clear-downloads", () => browser.downloads.clearFinished());
  ipcMain.on("browser:layout", (e, layout: unknown) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (win instanceof BrowserWindow) browser.attachHost(win);
    if (isViewportLayout(layout)) browser.setLayout(layout);
  });
}

function registerExtensionIpc(browser: BrowserManager): void {
  ipcMain.handle("browser:ext-load-unpacked", async (e) => {
    await browser.ensureReady();
    const win = BrowserWindow.fromWebContents(e.sender);
    return browser.extensions.loadUnpacked(win instanceof BrowserWindow ? win : null);
  });
  ipcMain.handle("browser:ext-reload", async (_e, id: unknown) => {
    await browser.ensureReady();
    return typeof id === "string" ? browser.extensions.reloadExtension(id) : { ok: false, error: "Invalid ID" };
  });
  ipcMain.handle("browser:ext-remove", async (_e, id: unknown) => {
    await browser.ensureReady();
    return typeof id === "string" ? browser.extensions.removeExtension(id) : { ok: false, error: "Invalid ID" };
  });
  ipcMain.handle("browser:ext-install-id", async (_e, input: unknown) => {
    await browser.ensureReady();
    return typeof input === "string"
      ? browser.extensions.installByIdOrUrl(input)
      : { ok: false, error: "Invalid input" };
  });
  ipcMain.handle("browser:ext-start-sw", async (_e, id: unknown) => {
    await browser.ensureReady();
    return typeof id === "string" ? browser.extensions.startServiceWorker(id) : { ok: false, error: "Invalid ID" };
  });
  ipcMain.handle("browser:ext-inspect-sw", async (_e, id: unknown) => {
    await browser.ensureReady();
    return typeof id === "string" ? browser.extensions.inspectServiceWorker(id) : { ok: false, error: "Invalid ID" };
  });
  ipcMain.handle("browser:ext-open-options", async (_e, id: unknown) => {
    await browser.ensureReady();
    return typeof id === "string" ? browser.extensions.openOptions(id) : { ok: false, error: "Invalid ID" };
  });
  ipcMain.handle("browser:ext-open-popup", async (_e, id: unknown, devtools: unknown) => {
    await browser.ensureReady();
    return typeof id === "string"
      ? browser.extensions.openPopupWindow(id, devtools === true)
      : { ok: false, error: "Invalid ID" };
  });
  ipcMain.handle("browser:ext-reveal-path", async (_e, id: unknown) => {
    await browser.ensureReady();
    return typeof id === "string" ? browser.extensions.revealPath(id) : { ok: false, error: "Invalid ID" };
  });
  ipcMain.handle("browser:ext-clear-logs", (_e, id: unknown) => {
    browser.extensions.clearLogs(typeof id === "string" ? id : undefined);
  });
}

export function registerBrowserIpc(browser: BrowserManager): void {
  registerTabIpc(browser);
  registerExtensionIpc(browser);
}
