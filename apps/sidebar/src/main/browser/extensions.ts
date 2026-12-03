import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { app, shell, type BaseWindow, type BrowserWindow, type Session, type WebContents } from "electron";
import type { ElectronChromeExtensions } from "electron-chrome-extensions";
import {
  installChromeWebStore,
  installExtension,
  uninstallExtension,
  updateExtensions,
} from "electron-chrome-web-store";
import type { BrowserActionResult, BrowserExtensionInfo, BrowserExtensionLogEntry } from "../../shared/browser-ipc.js";
import {
  describeExtension,
  findServiceWorkerInspectorUrl,
  installDiagnosticWatchers,
  openInspectorWindow,
  readManifestPath,
} from "./extensions-diag.js";
import {
  disabledToInfo,
  ExtensionLogStore,
  inspectUnpackedManifest,
  parseExtensionIdInput,
  saveExtensionConfig,
  type DisabledExtensionRecord,
} from "./extensions-store.js";
import {
  buildDisabledRecord,
  createChromeExtensions,
  ExtensionWatchManager,
  flushExtensionWarnings,
  launchExtensionPopupWindow,
  pickUnpackedExtensionDir,
  restorePersistedExtensions,
  wakeExtensionServiceWorker,
} from "./extensions-watch.js";

export interface ExtensionTabBridge {
  createTab(url: string, active: boolean): [WebContents, BaseWindow];
  selectTab(tab: WebContents): void;
  removeTab(tab: WebContents): void;
  onExtensionsChanged(): void;
  onLogAppended(entry: BrowserExtensionLogEntry): void;
  onLogsReset(): void;
}

export class BrowserExtensionHost {
  readonly logs = new ExtensionLogStore();
  private readonly unpackedPaths = new Set<string>();
  readonly chromeExtensions: ElectronChromeExtensions;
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
    this.chromeExtensions = createChromeExtensions(this.browserSession, this.bridge);
  }

  async init(): Promise<void> {
    this.stopDiagnostics = installDiagnosticWatchers({
      browserSession: this.browserSession,
      logs: this.logs,
      pendingWarnings: this.pendingWarnings,
      onExtensionsChanged: () => this.bridge.onExtensionsChanged(),
      onLogAppended: (entry) => this.bridge.onLogAppended(entry),
      flushWarningsFor: (ext) => this.flushWarningsFor(ext),
    });

    await installChromeWebStore({
      session: this.browserSession,
      extensionsPath: this.extensionsDir,
      autoUpdate: false,
      loadExtensions: true,
      allowUnpackedExtensions: true,
    });
    await restorePersistedExtensions({
      userDataDir: this.userDataDir,
      browserSession: this.browserSession,
      unpackedPaths: this.unpackedPaths,
      disabled: this.disabled,
      flushWarningsFor: (ext) => this.flushWarningsFor(ext),
      persistConfig: () => this.persistConfig(),
    });
    this.updateTimer = setTimeout(() => void updateExtensions(this.browserSession), 15_000);
    this.updateTimer.unref();
  }

  async loadUnpacked(parent: BaseWindow | null): Promise<BrowserActionResult> {
    const dir = await pickUnpackedExtensionDir(parent);
    return dir ? this.loadUnpackedDir(dir) : { ok: false, error: "cancelled" };
  }

  async loadUnpackedDir(rawDir: string): Promise<BrowserActionResult> {
    const dir = resolve(rawDir);
    const check = inspectUnpackedManifest(dir);
    if (!check.ok) return { ok: false, error: check.error };
    try {
      const existing = this.browserSession.extensions.getAllExtensions().find((e) => resolve(e.path) === dir);
      if (existing) this.browserSession.extensions.removeExtension(existing.id);
      const loaded = await this.browserSession.extensions.loadExtension(dir, { allowFileAccess: true });
      this.disabled.delete(loaded.id);
      this.unpackedPaths.add(dir);
      this.persistConfig();
      this.flushWarningsFor(loaded);
      this.bridge.onExtensionsChanged();
      return { ok: true, id: loaded.id };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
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
    try {
      this.logs.clear(extensionId);
      this.bridge.onLogsReset();
      this.browserSession.extensions.removeExtension(extensionId);
      const reloaded = await this.browserSession.extensions.loadExtension(extPath, { allowFileAccess: true });
      this.flushWarningsFor(reloaded);
      await this.startServiceWorker(reloaded.id);
      this.bridge.onExtensionsChanged();
      return { ok: true, id: reloaded.id };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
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
    try {
      if (this.unpackedPaths.has(extPath)) {
        this.browserSession.extensions.removeExtension(extensionId);
        this.unpackedPaths.delete(extPath);
        this.persistConfig();
      } else {
        await uninstallExtension(extensionId, { session: this.browserSession, extensionsPath: this.extensionsDir });
      }
      this.clearLogs(extensionId);
      return { ok: true, id: extensionId };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async installByIdOrUrl(raw: string): Promise<BrowserActionResult> {
    const extId = parseExtensionIdInput(raw);
    if (!extId) return { ok: false, error: "Enter a 32-character Chrome extension ID or Web Store URL" };
    try {
      const ext = await installExtension(extId, { session: this.browserSession, extensionsPath: this.extensionsDir });
      this.disabled.delete(ext.id);
      this.persistConfig();
      this.bridge.onExtensionsChanged();
      return { ok: true, id: ext.id };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async startServiceWorker(extensionId: string): Promise<BrowserActionResult> {
    const ext = this.browserSession.extensions.getExtension(extensionId);
    if (!ext) return { ok: false, error: "Extension not found" };
    const res = await wakeExtensionServiceWorker(this.browserSession, ext);
    if (res.ok) this.bridge.onExtensionsChanged();
    return res;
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
    const win = openInspectorWindow(`Service Worker: ${ext.name}`, inspectorUrl, () => {
      this.swWindows.delete(extensionId);
    });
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
    return ext
      ? launchExtensionPopupWindow(this.browserSession, ext, openDevTools)
      : { ok: false, error: "Extension not found" };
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
      .map((ext) =>
        describeExtension({ ext, running, unpackedPaths: this.unpackedPaths, watchingIds, logs: this.logs }),
      );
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
    try {
      const loaded = await this.browserSession.extensions.loadExtension(rec.path, { allowFileAccess: true });
      this.disabled.delete(extensionId);
      this.disabled.delete(loaded.id);
      this.persistConfig();
      this.flushWarningsFor(loaded);
      this.bridge.onExtensionsChanged();
      return { ok: true, id: loaded.id };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  private persistConfig(): void {
    saveExtensionConfig(this.userDataDir, {
      unpackedPaths: [...this.unpackedPaths],
      disabled: [...this.disabled.values()],
    });
  }

  private flushWarningsFor(ext: Electron.Extension): void {
    flushExtensionWarnings(ext, this.pendingWarnings, this.logs, (log) => this.bridge.onLogAppended(log));
  }
}
