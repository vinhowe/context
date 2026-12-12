import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  net,
  screen,
  shell,
  type BaseWindow,
  type Session,
  type WebContents,
} from "electron";
import { ElectronChromeExtensions } from "electron-chrome-extensions";
import type { EventEmitter } from "node:events";
import {
  installChromeWebStore,
  installExtension,
  uninstallExtension,
  updateExtensions,
} from "electron-chrome-web-store";
import type { BrowserActionResult, BrowserExtensionInfo, BrowserExtensionLogEntry } from "../../shared/browser-ipc.js";
import {
  buildDisabledRecord,
  buildGoogleAuthUaPreloadCjs,
  clampExtensionPopupPosition,
  computeExtensionWindowBounds,
  describeExtension,
  disabledToInfo,
  EXTENSION_BROWSER_SYNC_CJS,
  EXTENSION_SW_SHIM_CJS,
  extensionIdFromUrl,
  ExtensionLogStore,
  ExtensionWatchManager,
  inspectUnpackedManifest,
  loadExtensionConfig,
  normalizeLogLevel,
  parseExtensionIdInput,
  parseLoadWarning,
  readManifestPath,
  saveExtensionConfig,
  type DisabledExtensionRecord,
} from "./extensions-store.js";
import { firefoxUserAgent } from "./helpers.js";

interface CdpTarget {
  readonly type?: string;
  readonly url?: string;
  readonly devtoolsFrontendUrl?: string;
}

function firstUrl(url: string | string[] | undefined): string | undefined {
  return typeof url === "string" ? url : Array.isArray(url) ? url[0] : undefined;
}

function writePreloadScript(userDataDir: string, filename: string, content: string): string {
  mkdirSync(userDataDir, { recursive: true });
  const filePath = join(userDataDir, filename);
  if (!existsSync(filePath) || readFileSync(filePath, "utf8") !== content) writeFileSync(filePath, content, "utf8");
  return filePath;
}

function registerExtensionPreload(
  browserSession: Session,
  userDataDir: string,
  filename: string,
  idSuffix: string,
  content: string,
): void {
  const filePath = writePreloadScript(userDataDir, filename, content);
  browserSession.registerPreloadScript({ id: `context-ext-sw-${idSuffix}`, type: "service-worker", filePath });
  browserSession.registerPreloadScript({
    id: `context-ext-frame-${idSuffix}`,
    type: "frame",
    filePath,
    includeGlobs: ["chrome-extension://*"],
  });
}

/** Register MV3 service-worker & frame CJS shims (chrome/browser.commands) before electron-chrome-extensions freezes chrome. */
export function registerExtensionApiShims(browserSession: Session, userDataDir: string): void {
  registerExtensionPreload(browserSession, userDataDir, "browser-ext-sw-shim.cjs", "shim", EXTENSION_SW_SHIM_CJS);
}

/** Mirror electron-chrome-extensions' patched `chrome.*` APIs onto Chromium 144+'s separate `globalThis.browser`. */
export function registerExtensionBrowserSync(browserSession: Session, userDataDir: string): void {
  registerExtensionPreload(
    browserSession,
    userDataDir,
    "browser-ext-browser-sync.cjs",
    "browser-sync",
    EXTENSION_BROWSER_SYNC_CJS,
  );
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

async function findServiceWorkerInspectorUrl(extId: string): Promise<string | null> {
  if (!process.env.SIDEBAR_DEBUG) return null;
  const port = process.env.SIDEBAR_DEBUG_PORT ?? "9334";
  try {
    const res = await net.fetch(`http://127.0.0.1:${port}/json/list`);
    if (!res.ok) return null;
    const targets = (await res.json()) as unknown;
    if (!Array.isArray(targets)) return null;
    const prefix = `chrome-extension://${extId}/`;
    const match = (targets as CdpTarget[]).find(
      (t) => t.type === "service_worker" && typeof t.url === "string" && t.url.startsWith(prefix),
    );
    if (!match?.devtoolsFrontendUrl) return null;
    const workerPath = match.devtoolsFrontendUrl.replace(/\/devtools\/inspector\.html\b/, "/devtools/worker_app.html");
    const full = workerPath.startsWith("http") ? workerPath : `http://127.0.0.1:${port}${workerPath}`;
    return full.includes("panel=") ? full : `${full}${full.includes("?") ? "&" : "?"}panel=console`;
  } catch {
    return null;
  }
}

interface ExtensionPopupLike extends EventEmitter {
  readonly browserWindow?: BrowserWindow;
  readonly parent?: BaseWindow;
}

export interface ExtensionTabBridge {
  getHostWindow?: () => BaseWindow | null;
  createTab(url: string, active: boolean): [WebContents, BaseWindow];
  selectTab(tab: WebContents): void;
  removeTab(tab: WebContents): void;
  onExtensionsChanged(): void;
  onLogAppended(entry: BrowserExtensionLogEntry): void;
  onLogsReset(): void;
}

export class BrowserExtensionHost {
  readonly logs = new ExtensionLogStore();
  readonly chromeExtensions: ElectronChromeExtensions;
  private readonly unpackedPaths = new Set<string>();
  private readonly disabled = new Map<string, DisabledExtensionRecord>();
  private readonly watchMgr = new ExtensionWatchManager();
  private readonly userDataDir = app.getPath("userData");
  private readonly extensionsDir = join(app.getPath("userData"), "browser-extensions");
  private readonly pendingWarnings: { path: string; warnings: string[] }[] = [];
  private readonly swWindows = new Map<string, BrowserWindow>();
  private stopDiagnostics: (() => void) | null = null;
  private updateTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly browserSession: Session,
    private readonly bridge: ExtensionTabBridge,
  ) {
    // Register the ElectronChromeExtensions router synchronously so renderer <browser-action-list>
    // observers and early tabs attach cleanly before deferred disk extension loading finishes.
    this.chromeExtensions = new ElectronChromeExtensions({
      session: browserSession,
      createTab: (details) =>
        Promise.resolve(bridge.createTab(firstUrl(details.url) ?? "about:blank", details.active !== false)),
      selectTab: (tab) => bridge.selectTab(tab),
      removeTab: (tab) => bridge.removeTab(tab),
      createWindow: (details) => {
        const host = bridge.getHostWindow?.() ?? null;
        const hostBounds = host && !host.isDestroyed() ? host.getBounds() : null;
        const display = hostBounds
          ? screen.getDisplayMatching(hostBounds)
          : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
        const bounds = computeExtensionWindowBounds(
          {
            ...(typeof details.left === "number" ? { left: details.left } : {}),
            ...(typeof details.top === "number" ? { top: details.top } : {}),
            ...(typeof details.width === "number" ? { width: details.width } : {}),
            ...(typeof details.height === "number" ? { height: details.height } : {}),
          },
          hostBounds,
          display.workArea,
        );
        const win = new BrowserWindow({
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
          webPreferences: { session: browserSession, sandbox: true, contextIsolation: true },
        });
        // Keep popup-type extension windows (e.g. Bitwarden unlock/popout) above the floating sidebar.
        if (details.type === "popup" || details.type === "panel") {
          win.setAlwaysOnTop(true, "pop-up-menu");
        }
        const url = firstUrl(details.url);
        if (url) void win.loadURL(url);
        return Promise.resolve(win);
      },
    });
    // Layer toolbar popups above the floating Accessibility sidebar and clamp inside Context's bounds.
    (this.chromeExtensions as unknown as EventEmitter).on(
      "browser-action-popup-created",
      (popup: ExtensionPopupLike) => {
        const popupWin = popup.browserWindow;
        if (popupWin && !popupWin.isDestroyed()) {
          popupWin.setAlwaysOnTop(true, "pop-up-menu");
        }
        popup.on("will-move", (pos: { x: number; y: number }) => {
          const bw = popup.browserWindow;
          const parent = popup.parent;
          if (!bw || bw.isDestroyed() || !parent || parent.isDestroyed()) return;
          const parentBounds = parent.getBounds();
          const viewBounds = bw.getBounds();
          const workArea = screen.getDisplayMatching(parentBounds).workArea;
          const clamped = clampExtensionPopupPosition(pos, viewBounds, parentBounds, workArea);
          pos.x = clamped.x;
          pos.y = clamped.y;
        });
      },
    );
  }

  async init(): Promise<void> {
    this.stopDiagnostics = this.installDiagnosticWatchers();
    await installChromeWebStore({
      session: this.browserSession,
      extensionsPath: this.extensionsDir,
      autoUpdate: false,
      loadExtensions: true,
      allowUnpackedExtensions: true,
    });
    await this.restorePersistedExtensions();
    this.updateTimer = setTimeout(() => void updateExtensions(this.browserSession), 15_000);
    this.updateTimer.unref();
  }

  async loadUnpacked(parent: BaseWindow | null): Promise<BrowserActionResult> {
    const opts: Electron.OpenDialogOptions = {
      title: "Load Unpacked Chrome Extension",
      properties: ["openDirectory"],
      buttonLabel: "Load Extension",
    };
    const picked =
      parent && !parent.isDestroyed() ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
    const dir = picked.canceled ? null : (picked.filePaths[0] ?? null);
    return dir ? this.loadUnpackedDir(dir) : { ok: false, error: "cancelled" };
  }

  private async runAction(fn: () => Promise<BrowserActionResult>): Promise<BrowserActionResult> {
    try {
      return await fn();
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  private appendLog(input: Parameters<ExtensionLogStore["push"]>[0]): void {
    this.bridge.onLogAppended(this.logs.push(input));
  }

  private recordLoadWarnings(extensionId: string, warnings: readonly string[]): void {
    for (const message of warnings) {
      this.appendLog({ extensionId, source: "load", level: "warn", message, sourceUrl: "manifest.json" });
    }
  }

  async loadUnpackedDir(rawDir: string): Promise<BrowserActionResult> {
    const dir = resolve(rawDir);
    const check = inspectUnpackedManifest(dir);
    if (!check.ok) return { ok: false, error: check.error };
    return this.runAction(async () => {
      const existing = this.browserSession.extensions.getAllExtensions().find((e) => resolve(e.path) === dir);
      if (existing) this.browserSession.extensions.removeExtension(existing.id);
      const loaded = await this.browserSession.extensions.loadExtension(dir, { allowFileAccess: true });
      this.disabled.delete(loaded.id);
      this.unpackedPaths.add(dir);
      this.persistConfig();
      this.flushWarningsFor(loaded);
      this.bridge.onExtensionsChanged();
      return { ok: true, id: loaded.id };
    });
  }

  async toggleExtension(extensionId: string, enabled: boolean): Promise<BrowserActionResult> {
    return enabled ? this.enableExtension(extensionId) : this.disableExtension(extensionId);
  }

  watchExtension(extensionId: string, watching: boolean): BrowserActionResult {
    if (!watching) {
      this.watchMgr.stop(extensionId);
      this.bridge.onExtensionsChanged();
      return { ok: true, id: extensionId };
    }
    const ext = this.browserSession.extensions.getExtension(extensionId);
    if (!ext) return { ok: false, error: "Extension must be enabled to watch" };
    const dir = resolve(ext.path);
    if (!this.unpackedPaths.has(dir)) return { ok: false, error: "Watch is only available for unpacked extensions" };
    const res = this.watchMgr.start(extensionId, dir, (id) => void this.reloadExtension(id));
    this.bridge.onExtensionsChanged();
    return res;
  }

  async reloadExtension(extensionId: string): Promise<BrowserActionResult> {
    const ext = this.browserSession.extensions.getExtension(extensionId);
    if (!ext) return { ok: false, error: "Extension not found" };
    const extPath = resolve(ext.path);
    const check = inspectUnpackedManifest(extPath);
    if (!check.ok) return { ok: false, error: check.error };
    return this.runAction(async () => {
      this.logs.clear(extensionId);
      this.bridge.onLogsReset();
      this.browserSession.extensions.removeExtension(extensionId);
      const reloaded = await this.browserSession.extensions.loadExtension(extPath, { allowFileAccess: true });
      this.flushWarningsFor(reloaded);
      await this.startServiceWorker(reloaded.id);
      this.bridge.onExtensionsChanged();
      return { ok: true, id: reloaded.id };
    });
  }

  async removeExtension(extensionId: string): Promise<BrowserActionResult> {
    this.watchMgr.stop(extensionId);
    const disabledRec = this.disabled.get(extensionId);
    if (disabledRec) {
      this.disabled.delete(extensionId);
      this.unpackedPaths.delete(resolve(disabledRec.path));
      this.persistConfig();
      this.clearLogs(extensionId);
      return { ok: true, id: extensionId };
    }
    const ext = this.browserSession.extensions.getExtension(extensionId);
    if (!ext) return { ok: false, error: "Extension not found" };
    const extPath = resolve(ext.path);
    return this.runAction(async () => {
      if (this.unpackedPaths.has(extPath)) {
        this.browserSession.extensions.removeExtension(extensionId);
        this.unpackedPaths.delete(extPath);
        this.persistConfig();
      } else {
        await uninstallExtension(extensionId, { session: this.browserSession, extensionsPath: this.extensionsDir });
      }
      this.clearLogs(extensionId);
      return { ok: true, id: extensionId };
    });
  }

  async installByIdOrUrl(raw: string): Promise<BrowserActionResult> {
    const extId = parseExtensionIdInput(raw);
    if (!extId) return { ok: false, error: "Enter a 32-character Chrome extension ID or Web Store URL" };
    return this.runAction(async () => {
      const ext = await installExtension(extId, { session: this.browserSession, extensionsPath: this.extensionsDir });
      this.disabled.delete(ext.id);
      this.persistConfig();
      this.bridge.onExtensionsChanged();
      return { ok: true, id: ext.id };
    });
  }

  async startServiceWorker(extensionId: string): Promise<BrowserActionResult> {
    const ext = this.browserSession.extensions.getExtension(extensionId);
    if (!ext) return { ok: false, error: "Extension not found" };
    const bg = (ext.manifest as Record<string, unknown>).background as Record<string, unknown> | undefined;
    if (typeof bg?.service_worker !== "string" || !bg.service_worker) {
      return { ok: false, error: "Extension does not declare an MV3 service worker" };
    }
    return this.runAction(async () => {
      await this.browserSession.serviceWorkers.startWorkerForScope(`chrome-extension://${ext.id}/`);
      this.bridge.onExtensionsChanged();
      return { ok: true, id: ext.id };
    });
  }

  async inspectServiceWorker(extensionId: string): Promise<BrowserActionResult> {
    const existing = this.swWindows.get(extensionId);
    if (existing && !existing.isDestroyed()) {
      existing.focus();
      return { ok: true, id: extensionId };
    }
    const ext = this.browserSession.extensions.getExtension(extensionId);
    if (!ext) return { ok: false, error: "Extension not found" };
    const started = await this.startServiceWorker(extensionId);
    if (!started.ok) return started;
    const inspectorUrl = await findServiceWorkerInspectorUrl(extensionId);
    if (!inspectorUrl) return this.openPopupWindow(extensionId, true);
    const win = new BrowserWindow({
      width: 980,
      height: 680,
      title: `Service Worker: ${ext.name}`,
      webPreferences: { sandbox: true, contextIsolation: true },
    });
    win.on("closed", () => this.swWindows.delete(extensionId));
    void win.loadURL(inspectorUrl);
    this.swWindows.set(extensionId, win);
    return { ok: true, id: extensionId };
  }

  openOptions(extensionId: string): BrowserActionResult {
    const ext = this.browserSession.extensions.getExtension(extensionId);
    if (!ext) return { ok: false, error: "Extension not found" };
    const page = readManifestPath(ext.manifest as Record<string, unknown>, "options");
    if (!page) return { ok: false, error: "Extension has no options page" };
    this.bridge.createTab(`chrome-extension://${ext.id}/${page.replace(/^\/+/, "")}`, true);
    return { ok: true, id: extensionId };
  }

  openPopupWindow(extensionId: string, openDevTools: boolean): BrowserActionResult {
    const ext = this.browserSession.extensions.getExtension(extensionId);
    if (!ext) return { ok: false, error: "Extension not found" };
    const page = readManifestPath(ext.manifest as Record<string, unknown>, "popup");
    if (!page) return { ok: false, error: "Extension has no popup page" };
    const win = new BrowserWindow({
      width: openDevTools ? 920 : 420,
      height: 640,
      title: `${ext.name}: Extension View`,
      webPreferences: { session: this.browserSession, sandbox: true, contextIsolation: true },
    });
    void win.loadURL(`chrome-extension://${ext.id}/${page.replace(/^\/+/, "")}`);
    if (openDevTools) win.webContents.once("dom-ready", () => win.webContents.openDevTools({ mode: "right" }));
    return { ok: true, id: ext.id };
  }

  revealPath(extensionId: string): BrowserActionResult {
    const targetPath =
      this.browserSession.extensions.getExtension(extensionId)?.path ?? this.disabled.get(extensionId)?.path;
    if (!targetPath) return { ok: false, error: "Extension not found" };
    shell.showItemInFolder(targetPath);
    return { ok: true, id: extensionId };
  }

  clearLogs(extensionId?: string): void {
    this.logs.clear(extensionId);
    this.bridge.onLogsReset();
    this.bridge.onExtensionsChanged();
  }

  listExtensions(): BrowserExtensionInfo[] {
    const running = this.browserSession.serviceWorkers.getAllRunning();
    const watchingIds = this.watchMgr.watchingIds();
    const live = this.browserSession.extensions
      .getAllExtensions()
      .map((ext) => describeExtension(ext, running, this.unpackedPaths, watchingIds, this.logs));
    const liveIds = new Set(live.map((e) => e.id));
    const off = [...this.disabled.values()].filter((d) => !liveIds.has(d.id)).map((d) => disabledToInfo(d, this.logs));
    return [...live, ...off].sort((a, b) => a.name.localeCompare(b.name));
  }

  listLogs(): BrowserExtensionLogEntry[] {
    return this.logs.list();
  }

  dispose(): void {
    if (this.updateTimer) clearTimeout(this.updateTimer);
    this.stopDiagnostics?.();
    this.stopDiagnostics = null;
    this.watchMgr.dispose();
  }

  private disableExtension(extensionId: string): BrowserActionResult {
    const ext = this.browserSession.extensions.getExtension(extensionId);
    if (!ext) return { ok: false, error: "Extension not found" };
    this.watchMgr.stop(extensionId);
    this.disabled.set(ext.id, buildDisabledRecord(ext, this.unpackedPaths, this.logs));
    this.browserSession.extensions.removeExtension(extensionId);
    this.persistConfig();
    this.bridge.onExtensionsChanged();
    return { ok: true, id: extensionId };
  }

  private async enableExtension(extensionId: string): Promise<BrowserActionResult> {
    const rec = this.disabled.get(extensionId);
    if (!rec) return { ok: false, error: "Extension is not disabled" };
    if (!existsSync(rec.path)) return { ok: false, error: `Extension directory missing: ${rec.path}` };
    return this.runAction(async () => {
      const loaded = await this.browserSession.extensions.loadExtension(rec.path, { allowFileAccess: true });
      this.disabled.delete(extensionId);
      this.disabled.delete(loaded.id);
      this.persistConfig();
      this.flushWarningsFor(loaded);
      this.bridge.onExtensionsChanged();
      return { ok: true, id: loaded.id };
    });
  }

  private persistConfig(): void {
    saveExtensionConfig(this.userDataDir, {
      unpackedPaths: [...this.unpackedPaths],
      disabled: [...this.disabled.values()],
    });
  }

  private async restorePersistedExtensions(): Promise<void> {
    const config = loadExtensionConfig(this.userDataDir);
    for (const rec of config.disabled) {
      this.disabled.set(rec.id, rec);
      if (this.browserSession.extensions.getExtension(rec.id)) {
        this.browserSession.extensions.removeExtension(rec.id);
      }
    }
    const disabledPaths = new Set(config.disabled.map((d) => resolve(d.path)));
    let pruned = false;
    for (const dir of config.unpackedPaths) {
      if (!existsSync(dir)) {
        pruned = true;
        continue;
      }
      this.unpackedPaths.add(dir);
      if (disabledPaths.has(dir)) continue;
      try {
        const ext = await this.browserSession.extensions.loadExtension(dir, { allowFileAccess: true });
        this.flushWarningsFor(ext);
      } catch (err) {
        console.warn("[browser] failed to reload unpacked extension:", dir, err);
      }
    }
    if (pruned) this.persistConfig();
  }

  private flushWarningsFor(ext: Electron.Extension): void {
    const target = resolve(ext.path);
    for (let i = this.pendingWarnings.length - 1; i >= 0; i--) {
      const entry = this.pendingWarnings[i];
      if (entry?.path !== target) continue;
      this.recordLoadWarnings(ext.id, entry.warnings);
      this.pendingWarnings.splice(i, 1);
    }
  }

  private installDiagnosticWatchers(): () => void {
    const onChanged = () => this.bridge.onExtensionsChanged();
    const onLoaded = (_e: Electron.Event, ext: Electron.Extension) => {
      this.flushWarningsFor(ext);
      onChanged();
    };
    const onSwConsole = (_e: Electron.Event, d: Electron.MessageDetails) => {
      let extId = extensionIdFromUrl(d.sourceUrl);
      if (!extId) {
        try {
          const info = this.browserSession.serviceWorkers.getInfoFromVersionID(d.versionId);
          extId = extensionIdFromUrl(info.scope) ?? extensionIdFromUrl(info.scriptUrl);
        } catch {
          extId = null;
        }
      }
      if (!extId) return;
      this.appendLog({
        extensionId: extId,
        source: "service-worker",
        level: normalizeLogLevel(d.level),
        message: d.message,
        sourceUrl: d.sourceUrl,
        lineNumber: d.lineNumber,
      });
    };
    const onWebContentsCreated = (_e: Electron.Event, wc: WebContents) => {
      if (wc.session !== this.browserSession) return;
      wc.on("console-message", (ev) => {
        const pageUrl = wc.getURL();
        const extId = extensionIdFromUrl(ev.sourceId) ?? extensionIdFromUrl(pageUrl);
        if (!extId) return;
        const source = extensionIdFromUrl(pageUrl) && pageUrl.includes("popup") ? "popup" : "page";
        this.appendLog({
          extensionId: extId,
          source,
          level: normalizeLogLevel(ev.level),
          message: ev.message,
          sourceUrl: ev.sourceId || pageUrl,
          lineNumber: ev.lineNumber,
        });
      });
    };
    const onWarning = (warning: Error) => {
      if (warning.name !== "ExtensionLoadWarning") return;
      const parsed = parseLoadWarning(warning.message);
      if (!parsed) return;
      const ext = this.browserSession.extensions.getAllExtensions().find((e) => resolve(e.path) === parsed.path);
      if (!ext) {
        this.pendingWarnings.push(parsed);
        return;
      }
      this.recordLoadWarnings(ext.id, parsed.warnings);
    };

    this.browserSession.extensions.on("extension-loaded", onLoaded);
    this.browserSession.extensions.on("extension-unloaded", onChanged);
    this.browserSession.serviceWorkers.on("registration-completed", onChanged);
    this.browserSession.serviceWorkers.on("running-status-changed", onChanged);
    this.browserSession.serviceWorkers.on("console-message", onSwConsole);
    app.on("web-contents-created", onWebContentsCreated);
    process.on("warning", onWarning);

    return () => {
      this.browserSession.extensions.removeListener("extension-loaded", onLoaded);
      this.browserSession.extensions.removeListener("extension-unloaded", onChanged);
      this.browserSession.serviceWorkers.removeListener("registration-completed", onChanged);
      this.browserSession.serviceWorkers.removeListener("running-status-changed", onChanged);
      this.browserSession.serviceWorkers.removeListener("console-message", onSwConsole);
      app.removeListener("web-contents-created", onWebContentsCreated);
      process.removeListener("warning", onWarning);
    };
  }
}
