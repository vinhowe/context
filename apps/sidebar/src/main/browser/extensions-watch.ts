import { existsSync, mkdirSync, readFileSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { join, resolve } from "node:path";
import { BrowserWindow, dialog, type BaseWindow, type Session, type WebContents } from "electron";
import { ElectronChromeExtensions } from "electron-chrome-extensions";
import type { BrowserActionResult, BrowserExtensionLogEntry } from "../../shared/browser-ipc.js";
import { describeExtension, firstUrl, popupBounds, readManifestPath } from "./extensions-diag.js";
import {
  buildGoogleAuthUaPreloadCjs,
  EXTENSION_BROWSER_SYNC_CJS,
  EXTENSION_SW_SHIM_CJS,
  loadExtensionConfig,
  type DisabledExtensionRecord,
  type ExtensionLogStore,
} from "./extensions-store.js";
import { firefoxUserAgent } from "./helpers.js";

/** Manages debounced fs.watch auto-reloads for unpacked Chrome extensions. */
export class ExtensionWatchManager {
  private readonly watchers = new Map<string, FSWatcher>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  watchingIds(): Set<string> {
    return new Set(this.watchers.keys());
  }

  start(extensionId: string, dir: string, onReload: (id: string) => void): BrowserActionResult {
    this.stop(extensionId);
    try {
      const watcher = watch(dir, { recursive: true }, () => this.schedule(extensionId, onReload));
      watcher.on("error", () => this.stop(extensionId));
      this.watchers.set(extensionId, watcher);
      return { ok: true, id: extensionId };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  stop(extensionId: string): void {
    const timer = this.timers.get(extensionId);
    if (timer) clearTimeout(timer);
    this.timers.delete(extensionId);
    const watcher = this.watchers.get(extensionId);
    if (watcher) watcher.close();
    this.watchers.delete(extensionId);
  }

  dispose(): void {
    for (const id of [...this.watchers.keys()]) this.stop(id);
  }

  private schedule(extensionId: string, onReload: (id: string) => void): void {
    const prev = this.timers.get(extensionId);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      this.timers.delete(extensionId);
      onReload(extensionId);
    }, 300);
    timer.unref();
    this.timers.set(extensionId, timer);
  }
}

export function buildDisabledRecord(
  ext: Electron.Extension,
  unpackedPaths: ReadonlySet<string>,
  logs: ExtensionLogStore,
): DisabledExtensionRecord {
  const info = describeExtension({ ext, running: {}, unpackedPaths, watchingIds: new Set(), logs });
  return {
    id: info.id,
    name: info.name,
    version: info.version,
    description: info.description,
    path: info.path,
    source: info.source,
    manifestVersion: info.manifestVersion,
    permissions: info.permissions,
    hostPermissions: info.hostPermissions,
    hasPopup: info.hasPopup,
    hasOptions: info.hasOptions,
  };
}

export async function restorePersistedExtensions(opts: {
  userDataDir: string;
  browserSession: Session;
  unpackedPaths: Set<string>;
  disabled: Map<string, DisabledExtensionRecord>;
  flushWarningsFor: (ext: Electron.Extension) => void;
  persistConfig: () => void;
}): Promise<void> {
  const config = loadExtensionConfig(opts.userDataDir);
  for (const rec of config.disabled) {
    opts.disabled.set(rec.id, rec);
    if (opts.browserSession.extensions.getExtension(rec.id)) {
      opts.browserSession.extensions.removeExtension(rec.id);
    }
  }
  const disabledPaths = new Set(config.disabled.map((d) => resolve(d.path)));
  let pruned = false;
  for (const dir of config.unpackedPaths) {
    if (!existsSync(dir)) {
      pruned = true;
      continue;
    }
    opts.unpackedPaths.add(dir);
    if (disabledPaths.has(dir)) continue;
    try {
      const ext = await opts.browserSession.extensions.loadExtension(dir, { allowFileAccess: true });
      opts.flushWarningsFor(ext);
    } catch (err) {
      console.warn("[browser] failed to reload unpacked extension:", dir, err);
    }
  }
  if (pruned) opts.persistConfig();
}

export async function pickUnpackedExtensionDir(parent: BaseWindow | null): Promise<string | null> {
  const opts: Electron.OpenDialogOptions = {
    title: "Load Unpacked Chrome Extension",
    properties: ["openDirectory"],
    buttonLabel: "Load Extension",
  };
  const picked =
    parent && !parent.isDestroyed() ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
  return picked.canceled ? null : (picked.filePaths[0] ?? null);
}

export function launchExtensionPopupWindow(
  browserSession: Session,
  ext: Electron.Extension,
  openDevTools: boolean,
): BrowserActionResult {
  const page = readManifestPath(ext.manifest as Record<string, unknown>, "popup");
  if (!page) return { ok: false, error: "Extension has no popup page" };
  const win = new BrowserWindow({
    width: openDevTools ? 920 : 420,
    height: 640,
    title: `${ext.name}: Extension View`,
    webPreferences: { session: browserSession, sandbox: true, contextIsolation: true },
  });
  void win.loadURL(`chrome-extension://${ext.id}/${page.replace(/^\/+/, "")}`);
  if (openDevTools) win.webContents.once("dom-ready", () => win.webContents.openDevTools({ mode: "right" }));
  return { ok: true, id: ext.id };
}

function writePreloadScript(userDataDir: string, filename: string, content: string): string {
  mkdirSync(userDataDir, { recursive: true });
  const filePath = join(userDataDir, filename);
  if (!existsSync(filePath) || readFileSync(filePath, "utf8") !== content) {
    writeFileSync(filePath, content, "utf8");
  }
  return filePath;
}

/** Register MV3 service-worker & frame CJS shims (chrome/browser.commands) before electron-chrome-extensions freezes chrome. */
export function registerExtensionApiShims(browserSession: Session, userDataDir: string): void {
  const filePath = writePreloadScript(userDataDir, "browser-ext-sw-shim.cjs", EXTENSION_SW_SHIM_CJS);
  browserSession.registerPreloadScript({ id: "context-ext-sw-shim", type: "service-worker", filePath });
  browserSession.registerPreloadScript({
    id: "context-ext-frame-shim",
    type: "frame",
    filePath,
    includeGlobs: ["chrome-extension://*"],
  });
}

/** Mirror electron-chrome-extensions' patched `chrome.*` APIs onto Chromium 144+'s separate `globalThis.browser`. */
export function registerExtensionBrowserSync(browserSession: Session, userDataDir: string): void {
  const filePath = writePreloadScript(userDataDir, "browser-ext-browser-sync.cjs", EXTENSION_BROWSER_SYNC_CJS);
  browserSession.registerPreloadScript({ id: "context-ext-sw-browser-sync", type: "service-worker", filePath });
  browserSession.registerPreloadScript({
    id: "context-ext-frame-browser-sync",
    type: "frame",
    filePath,
    includeGlobs: ["chrome-extension://*"],
  });
}

/** Register frame preload on Google auth origins so JS `navigator.userAgent` matches our Firefox headers across redirects. */
export function registerGoogleAuthUaPreload(browserSession: Session, userDataDir: string): void {
  const filePath = writePreloadScript(
    userDataDir,
    "browser-google-auth-ua.cjs",
    buildGoogleAuthUaPreloadCjs(firefoxUserAgent()),
  );
  browserSession.registerPreloadScript({
    id: "context-google-auth-ua",
    type: "frame",
    filePath,
    matches: ["https://*.google.com/*", "https://google.com/*", "https://accounts.youtube.com/*"],
    excludeMatches: ["https://chromewebstore.google.com/*"],
  });
}

export function createChromeExtensions(
  browserSession: Session,
  bridge: {
    createTab(url: string, active: boolean): [WebContents, BaseWindow];
    selectTab(tab: WebContents): void;
    removeTab(tab: WebContents): void;
  },
): ElectronChromeExtensions {
  return new ElectronChromeExtensions({
    session: browserSession,
    createTab: (details) =>
      Promise.resolve(bridge.createTab(firstUrl(details.url) ?? "about:blank", details.active !== false)),
    selectTab: (tab) => bridge.selectTab(tab),
    removeTab: (tab) => bridge.removeTab(tab),
    createWindow: (details) => {
      const win = new BrowserWindow({
        ...popupBounds(details),
        webPreferences: { session: browserSession, sandbox: true, contextIsolation: true },
      });
      const url = firstUrl(details.url);
      if (url) void win.loadURL(url);
      return Promise.resolve(win);
    },
  });
}

export async function wakeExtensionServiceWorker(
  browserSession: Session,
  ext: Electron.Extension,
): Promise<BrowserActionResult> {
  const bg = (ext.manifest as Record<string, unknown>).background as Record<string, unknown> | undefined;
  if (typeof bg?.service_worker !== "string" || !bg.service_worker) {
    return { ok: false, error: "Extension does not declare an MV3 service worker" };
  }
  try {
    await browserSession.serviceWorkers.startWorkerForScope(`chrome-extension://${ext.id}/`);
    return { ok: true, id: ext.id };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function flushExtensionWarnings(
  ext: Electron.Extension,
  pendingWarnings: { path: string; warnings: string[] }[],
  logs: ExtensionLogStore,
  onLogAppended: (entry: BrowserExtensionLogEntry) => void,
): void {
  const target = resolve(ext.path);
  for (let i = pendingWarnings.length - 1; i >= 0; i--) {
    const entry = pendingWarnings[i];
    if (entry?.path !== target) continue;
    for (const w of entry.warnings) {
      onLogAppended(
        logs.push({ extensionId: ext.id, source: "load", level: "warn", message: w, sourceUrl: "manifest.json" }),
      );
    }
    pendingWarnings.splice(i, 1);
  }
}
