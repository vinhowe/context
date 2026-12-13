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

function applySwipeNavigation(wc: WebContents | null, direction: string): void {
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

const IS_EDITABLE_FOCUS_SCRIPT = `(() => {
  let doc = document;
  let el = doc.activeElement;
  for (let i = 0; i < 8 && el; i++) {
    if (el.isContentEditable) return true;
    const tag = el.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return !el.readOnly && !el.disabled;
    if (el.shadowRoot && el.shadowRoot.activeElement) {
      el = el.shadowRoot.activeElement;
      continue;
    }
    if (tag === "IFRAME") {
      try {
        const inner = el.contentDocument;
        if (!inner || !inner.activeElement) break;
        el = inner.activeElement;
        continue;
      } catch {
        return true;
      }
    }
    break;
  }
  return false;
})()`;

async function navigateIfNotEditable(wc: WebContents | null, action: "back" | "forward"): Promise<void> {
  if (!wc || wc.isDestroyed()) return;
  const canMove = action === "back" ? wc.navigationHistory.canGoBack() : wc.navigationHistory.canGoForward();
  if (!canMove) return;
  try {
    const editable: unknown = await wc.executeJavaScript(IS_EDITABLE_FOCUS_SCRIPT, true);
    if (editable === true || wc.isDestroyed()) return;
  } catch {
    return;
  }
  applyNavAction(wc, action);
}

export function attachHostWindowListeners(
  win: BaseWindow,
  handlers: {
    readonly isVisible: () => boolean;
    readonly getActiveWc: () => WebContents | null;
    readonly onHideBubble: () => void;
    readonly onClosed: () => void;
  },
): () => void {
  const onSwipe = (_e: Electron.Event, dir: string): void => {
    if (handlers.isVisible()) applySwipeNavigation(handlers.getActiveWc(), dir);
  };
  const onAppCommand = (_e: Electron.Event, cmd: string): void => {
    if (!handlers.isVisible()) return;
    if (cmd === "browser-backward") applyNavAction(handlers.getActiveWc(), "back");
    else if (cmd === "browser-forward") applyNavAction(handlers.getActiveWc(), "forward");
  };
  win.on("swipe", onSwipe);
  win.on("app-command", onAppCommand);
  win.on("blur", handlers.onHideBubble);
  win.on("move", handlers.onHideBubble);
  win.on("closed", handlers.onClosed);
  return () => {
    if (win.isDestroyed()) return;
    win.removeListener("swipe", onSwipe);
    win.removeListener("app-command", onAppCommand);
    win.removeListener("blur", handlers.onHideBubble);
    win.removeListener("move", handlers.onHideBubble);
    win.removeListener("closed", handlers.onClosed);
  };
}

export function historyUrlAtOffset(wc: WebContents | null, offset: -1 | 0 | 1): string | null {
  if (!wc || wc.isDestroyed()) return null;
  if (offset === 0) return wc.getURL() || null;
  const entries = wc.navigationHistory.getAllEntries();
  const target = entries[wc.navigationHistory.getActiveIndex() + offset];
  return target?.url ?? null;
}

export interface BrowserInputHandlers {
  readonly pool: BrowserTabPool;
  readonly ensureHost: () => BaseWindow | null;
  readonly sendHostCommand: (command: BrowserHostCommand, focusHost: boolean) => void;
  readonly onControlCycle?: (delta: -1 | 1) => void;
  readonly togglePin: () => void;
  readonly copyActiveUrl: () => Promise<boolean>;
  readonly viewSource: () => void;
  readonly openHistory: () => void;
}

type ActionDispatch = {
  readonly [K in BrowserInputAction["kind"]]: (
    action: Extract<BrowserInputAction, { readonly kind: K }>,
    h: BrowserInputHandlers,
  ) => void;
};

const ACTION_DISPATCH: ActionDispatch = {
  host: (a, h) => {
    if (a.command === "toggle-pin") return h.togglePin();
    if ((a.command === "mru-next" || a.command === "mru-prev") && h.onControlCycle) {
      return h.onControlCycle(a.command === "mru-prev" ? -1 : 1);
    }
    h.sendHostCommand(a.command, a.focusHost);
  },
  "toggle-pin-tab": (_a, h) => {
    if (h.pool.activeTabUid !== null) h.pool.togglePin(h.pool.activeTabUid);
  },
  "save-page": (_a, h) => void savePageWithDialog(h.ensureHost(), h.pool.activeWebContents()),
  "copy-url": (_a, h) => void h.copyActiveUrl(),
  reload: (a, h) => applyNavAction(h.pool.activeWebContents(), a.ignoreCache ? "reload-hard" : "reload"),
  nav: (a, h) => applyNavAction(h.pool.activeWebContents(), a.action),
  "nav-if-not-editable": (a, h) => void navigateIfNotEditable(h.pool.activeWebContents(), a.action),
  "stop-load": (_a, h) => {
    const wc = h.pool.activeWebContents();
    if (wc?.isLoading()) wc.stop();
  },
  "step-tab": (a, h) => h.pool.step(a.delta),
  "jump-tab": (a, h) => h.pool.jumpToIndex(a.index),
  devtools: (_a, h) => h.pool.toggleDevTools(),
  "view-source": (_a, h) => h.viewSource(),
  "open-history": (_a, h) => h.openHistory(),
  zoom: (a, h) => h.pool.setZoom(a.delta),
  print: (_a, h) => h.pool.activeWebContents()?.print(),
};

export function executeBrowserInputAction(action: BrowserInputAction, h: BrowserInputHandlers): void {
  const fn = ACTION_DISPATCH[action.kind] as (a: BrowserInputAction, handlers: BrowserInputHandlers) => void;
  fn(action, h);
}
