// Main-process browser action helpers: Save Page As, Save PDF, and Arc shortcut dispatch.
import { writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { app, dialog, type BaseWindow, type WebContents } from "electron";
import type { BrowserActionResult, BrowserHostCommand } from "../../shared/browser-ipc.js";
import type { BrowserDownloadManager } from "./downloads.js";
import type { BrowserInputAction } from "./shortcuts.js";
import type { BrowserTabPool } from "./tabs.js";

function sanitizeFilename(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[/\\:*?"<>|]+/g, "-")
    .replace(/\s+/g, " ")
    .slice(0, 80);
  return cleaned || "page";
}

export async function savePageWithDialog(
  parent: BaseWindow | null,
  wc: WebContents | null,
): Promise<BrowserActionResult> {
  if (!wc) return { ok: false, error: "No active browser tab" };
  const defaultPath = join(app.getPath("downloads"), `${sanitizeFilename(wc.getTitle())}.html`);
  const options: Electron.SaveDialogOptions = {
    title: "Save Page As",
    defaultPath,
    filters: [{ name: "Webpage, Complete", extensions: ["html", "htm"] }],
  };
  const picked = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
  if (picked.canceled || !picked.filePath) return { ok: false, error: "cancelled" };
  try {
    await wc.savePage(picked.filePath, "HTMLComplete");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function savePdfToDownloads(
  wc: WebContents | null,
  downloads: BrowserDownloadManager,
): Promise<BrowserActionResult> {
  if (!wc) return { ok: false, error: "No active browser tab" };
  try {
    const data = await wc.printToPDF({});
    const filename = basename(`page-${Date.now()}.pdf`);
    const filePath = join(app.getPath("downloads"), filename);
    writeFileSync(filePath, data);
    downloads.registerSynthetic(filename, filePath, data.length);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function applyNavAction(
  wc: WebContents | null,
  action: "back" | "forward" | "reload" | "reload-hard" | "stop",
): void {
  if (!wc) return;
  if (action === "back") wc.navigationHistory.goBack();
  else if (action === "forward") wc.navigationHistory.goForward();
  else if (action === "reload") wc.reload();
  else if (action === "reload-hard") wc.reloadIgnoringCache();
  else wc.stop();
}

export function applySwipeNavigation(wc: WebContents | null, direction: string): void {
  if (!wc) return;
  if (direction === "left" && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
  if (direction === "right" && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
}

export function applyFindInPage(
  wc: WebContents | null,
  text: string,
  opts: { forward: boolean; findNext: boolean },
  onCleared: () => void,
): void {
  if (!wc) return;
  if (!text) {
    wc.stopFindInPage("clearSelection");
    onCleared();
    return;
  }
  wc.findInPage(text, opts);
}

export interface BrowserInputHandlers {
  readonly pool: BrowserTabPool;
  readonly ensureHost: () => BaseWindow | null;
  readonly sendHostCommand: (command: BrowserHostCommand, focusHost: boolean) => void;
  readonly togglePin: () => void;
  readonly reopenClosedTab: () => Promise<number | null>;
  readonly copyActiveUrl: () => Promise<boolean>;
}

type ActionDispatch = {
  readonly [K in BrowserInputAction["kind"]]: (
    action: Extract<BrowserInputAction, { readonly kind: K }>,
    h: BrowserInputHandlers,
  ) => void;
};

const ACTION_DISPATCH: ActionDispatch = {
  host: (a, h) => (a.command === "toggle-pin" ? h.togglePin() : h.sendHostCommand(a.command, a.focusHost)),
  "close-tab": (_a, h) => {
    if (h.pool.activeTabId !== null) h.pool.close(h.pool.activeTabId);
  },
  "toggle-pin-tab": (_a, h) => {
    if (h.pool.activeTabId !== null) h.pool.togglePin(h.pool.activeTabId);
  },
  "reopen-tab": (_a, h) => void h.reopenClosedTab(),
  "save-page": (_a, h) => void savePageWithDialog(h.ensureHost(), h.pool.activeWebContents()),
  "copy-url": (_a, h) => void h.copyActiveUrl(),
  reload: (a, h) => applyNavAction(h.pool.activeWebContents(), a.ignoreCache ? "reload-hard" : "reload"),
  nav: (a, h) => applyNavAction(h.pool.activeWebContents(), a.action),
  "step-tab": (a, h) => h.pool.step(a.delta),
  "jump-tab": (a, h) => h.pool.jumpToIndex(a.index),
  devtools: (_a, h) => h.pool.toggleDevTools(),
  zoom: (a, h) => h.pool.setZoom(a.delta),
  print: (_a, h) => h.pool.activeWebContents()?.print(),
};

export function executeBrowserInputAction(action: BrowserInputAction, h: BrowserInputHandlers): void {
  const fn = ACTION_DISPATCH[action.kind] as (a: BrowserInputAction, handlers: BrowserInputHandlers) => void;
  fn(action, h);
}
