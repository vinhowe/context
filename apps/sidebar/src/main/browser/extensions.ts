import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { app, BrowserWindow, dialog, session, shell, type Session, type WebContents } from "electron";
import { ElectronChromeExtensions } from "electron-chrome-extensions";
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
  firstUrl,
  installDiagnosticWatchers,
  openInspectorWindow,
  popupBounds,
  readManifestPath,
} from "./extensions-diag.js";
import {
  ExtensionLogStore,
  inspectUnpackedManifest,
  loadUnpackedPaths,
  parseExtensionIdInput,
  saveUnpackedPaths,
} from "./extensions-store.js";

export interface ExtensionTabBridge {
  createTab(url: string, active: boolean): [WebContents, BrowserWindow];
  selectTab(tab: WebContents): void;
  removeTab(tab: WebContents): void;
  onChanged(): void;
}

export class BrowserExtensionHost {
  readonly logs = new ExtensionLogStore();
  private chromeExtensions: ElectronChromeExtensions | null = null;
  private readonly unpackedPaths = new Set<string>();
  private readonly userDataDir = app.getPath("userData");
  private readonly extensionsDir = join(app.getPath("userData"), "browser-extensions");
  private readonly pendingWarnings: { path: string; warnings: string[] }[] = [];
  private readonly swWindows = new Map<string, BrowserWindow>();

  constructor(
    private readonly browserSession: Session,
    private readonly bridge: ExtensionTabBridge,
  ) {}

  async init(): Promise<ElectronChromeExtensions> {
    installDiagnosticWatchers({
      browserSession: this.browserSession,
      logs: this.logs,
      pendingWarnings: this.pendingWarnings,
      onChanged: () => this.bridge.onChanged(),
      flushWarningsFor: (ext) => this.flushWarningsFor(ext),
    });
    ElectronChromeExtensions.handleCRXProtocol(session.defaultSession);
    ElectronChromeExtensions.handleCRXProtocol(this.browserSession);

    const extHost: ElectronChromeExtensions = new ElectronChromeExtensions({
      session: this.browserSession,
      createTab: (details) =>
        Promise.resolve(
          this.bridge.createTab(details.url ?? "https://chromewebstore.google.com", details.active !== false),
        ),
      selectTab: (tab) => this.bridge.selectTab(tab),
      removeTab: (tab) => this.bridge.removeTab(tab),
      createWindow: (details) => Promise.resolve(this.createExtensionPopupWindow(extHost, details)),
      removeWindow: (win) => {
        if (!win.isDestroyed()) win.close();
      },
    });
    this.chromeExtensions = extHost;

    await installChromeWebStore({
      session: this.browserSession,
      extensionsPath: this.extensionsDir,
      autoUpdate: false,
      loadExtensions: true,
      allowUnpackedExtensions: true,
    });
    await this.restoreUnpackedExtensions();
    setTimeout(() => void updateExtensions(this.browserSession), 10_000).unref();
    return extHost;
  }

  async loadUnpacked(parent: BrowserWindow | null): Promise<BrowserActionResult> {
    const opts: Electron.OpenDialogOptions = {
      title: "Load Unpacked Chrome Extension",
      properties: ["openDirectory"],
      buttonLabel: "Load Extension",
    };
    const picked =
      parent && !parent.isDestroyed() ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
    const dir = picked.filePaths[0];
    if (picked.canceled || !dir) return { ok: false, error: "cancelled" };
    return this.loadUnpackedDir(dir);
  }

  async loadUnpackedDir(rawDir: string): Promise<BrowserActionResult> {
    const dir = resolve(rawDir);
    const check = inspectUnpackedManifest(dir);
    if (!check.ok) return { ok: false, error: check.error };
    try {
      const existing = this.browserSession.extensions.getAllExtensions().find((e) => resolve(e.path) === dir);
      if (existing) this.browserSession.extensions.removeExtension(existing.id);
      const loaded = await this.browserSession.extensions.loadExtension(dir, { allowFileAccess: true });
      this.unpackedPaths.add(dir);
      saveUnpackedPaths(this.userDataDir, [...this.unpackedPaths]);
      this.flushWarningsFor(loaded);
      this.bridge.onChanged();
      return { ok: true, id: loaded.id };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async reloadExtension(extensionId: string): Promise<BrowserActionResult> {
    const ext = this.browserSession.extensions.getExtension(extensionId);
    if (!ext) return { ok: false, error: "Extension not found" };
    const extPath = resolve(ext.path);
    const check = inspectUnpackedManifest(extPath);
    if (!check.ok) return { ok: false, error: check.error };
    try {
      this.logs.clear(extensionId);
      this.browserSession.extensions.removeExtension(extensionId);
      const reloaded = await this.browserSession.extensions.loadExtension(extPath, { allowFileAccess: true });
      this.flushWarningsFor(reloaded);
      await this.startServiceWorker(reloaded.id);
      this.bridge.onChanged();
      return { ok: true, id: reloaded.id };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async removeExtension(extensionId: string): Promise<BrowserActionResult> {
    const ext = this.browserSession.extensions.getExtension(extensionId);
    if (!ext) return { ok: false, error: "Extension not found" };
    const extPath = resolve(ext.path);
    try {
      if (this.unpackedPaths.has(extPath)) {
        this.browserSession.extensions.removeExtension(extensionId);
        this.unpackedPaths.delete(extPath);
        saveUnpackedPaths(this.userDataDir, [...this.unpackedPaths]);
      } else {
        await uninstallExtension(extensionId, { session: this.browserSession, extensionsPath: this.extensionsDir });
      }
      this.logs.clear(extensionId);
      this.bridge.onChanged();
      return { ok: true, id: extensionId };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async installByIdOrUrl(input: string): Promise<BrowserActionResult> {
    const id = parseExtensionIdInput(input);
    if (!id) return { ok: false, error: "Enter a 32-character extension ID or Chrome Web Store URL" };
    try {
      const existing = this.browserSession.extensions.getExtension(id);
      if (existing) return { ok: true, id: existing.id };
      await installExtension(id, { session: this.browserSession, extensionsPath: this.extensionsDir });
      this.bridge.onChanged();
      return { ok: true, id };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async startServiceWorker(extensionId: string): Promise<BrowserActionResult> {
    const ext = this.browserSession.extensions.getExtension(extensionId);
    if (!ext) return { ok: false, error: "Extension not found" };
    try {
      await this.browserSession.serviceWorkers.startWorkerForScope(`chrome-extension://${extensionId}/`);
      this.bridge.onChanged();
      return { ok: true, id: extensionId };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async inspectServiceWorker(extensionId: string): Promise<BrowserActionResult> {
    const ext = this.browserSession.extensions.getExtension(extensionId);
    if (!ext) return { ok: false, error: "Extension not found" };
    await this.startServiceWorker(extensionId);
    const existing = this.swWindows.get(extensionId);
    if (existing && !existing.isDestroyed()) {
      existing.show();
      existing.focus();
      return { ok: true, id: extensionId };
    }
    const inspectorUrl = await findServiceWorkerInspectorUrl(extensionId);
    if (!inspectorUrl) return this.openPopupWindow(extensionId, true);
    const win = openInspectorWindow(`DevTools — ${ext.name} (Service Worker)`, inspectorUrl, () =>
      this.swWindows.delete(extensionId),
    );
    this.swWindows.set(extensionId, win);
    return { ok: true, id: extensionId };
  }

  openOptions(extensionId: string): BrowserActionResult {
    const ext = this.browserSession.extensions.getExtension(extensionId);
    if (!ext) return { ok: false, error: "Extension not found" };
    const page = readManifestPath(ext.manifest as Record<string, unknown>, "options");
    if (!page) return { ok: false, error: "Extension has no options page" };
    this.bridge.createTab(`chrome-extension://${extensionId}/${page.replace(/^\/+/, "")}`, true);
    return { ok: true, id: extensionId };
  }

  openPopupWindow(extensionId: string, openDevTools = false): BrowserActionResult {
    const ext = this.browserSession.extensions.getExtension(extensionId);
    if (!ext) return { ok: false, error: "Extension not found" };
    const popup = readManifestPath(ext.manifest as Record<string, unknown>, "popup");
    const target = popup
      ? `chrome-extension://${extensionId}/${popup.replace(/^\/+/, "")}`
      : `chrome-extension://${extensionId}/manifest.json`;
    const win = new BrowserWindow({
      width: 440,
      height: 640,
      title: `${ext.name} — Extension View`,
      webPreferences: { session: this.browserSession, sandbox: true, contextIsolation: true },
    });
    const wc = win.webContents;
    this.chromeExtensions?.addTab(wc, win);
    win.on("closed", () => {
      if (!wc.isDestroyed()) this.chromeExtensions?.removeTab(wc);
    });
    void win.loadURL(target);
    if (openDevTools) wc.openDevTools({ mode: "detach" });
    return { ok: true, id: extensionId };
  }

  revealPath(extensionId: string): BrowserActionResult {
    const ext = this.browserSession.extensions.getExtension(extensionId);
    if (!ext) return { ok: false, error: "Extension not found" };
    shell.showItemInFolder(ext.path);
    return { ok: true, id: extensionId };
  }

  clearLogs(extensionId?: string): void {
    this.logs.clear(extensionId);
    this.bridge.onChanged();
  }

  listLogs(): readonly BrowserExtensionLogEntry[] {
    return this.logs.list();
  }

  listExtensions(): BrowserExtensionInfo[] {
    const running = this.browserSession.serviceWorkers.getAllRunning();
    return this.browserSession.extensions
      .getAllExtensions()
      .map((ext) => describeExtension(ext, running, this.unpackedPaths, this.logs))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  private createExtensionPopupWindow(
    extensions: ElectronChromeExtensions,
    details: chrome.windows.CreateData,
  ): BrowserWindow {
    const popup = new BrowserWindow({
      ...popupBounds(details),
      show: details.focused !== false,
      webPreferences: { session: this.browserSession, sandbox: true, contextIsolation: true },
    });
    const wc = popup.webContents;
    extensions.addTab(wc, popup);
    popup.on("closed", () => {
      if (!wc.isDestroyed()) extensions.removeTab(wc);
    });
    const target = firstUrl(details.url);
    if (target) void popup.loadURL(target);
    return popup;
  }

  private async restoreUnpackedExtensions(): Promise<void> {
    const saved = loadUnpackedPaths(this.userDataDir);
    const kept: string[] = [];
    for (const dir of saved) {
      if (!existsSync(dir)) continue;
      kept.push(dir);
      this.unpackedPaths.add(dir);
      try {
        const ext = await this.browserSession.extensions.loadExtension(dir, { allowFileAccess: true });
        this.flushWarningsFor(ext);
      } catch (err) {
        console.warn("[browser] failed to reload unpacked extension:", dir, err);
      }
    }
    if (kept.length !== saved.length) saveUnpackedPaths(this.userDataDir, kept);
  }

  private flushWarningsFor(ext: Electron.Extension): void {
    const target = resolve(ext.path);
    for (let i = this.pendingWarnings.length - 1; i >= 0; i--) {
      const entry = this.pendingWarnings[i];
      if (entry?.path !== target) continue;
      for (const w of entry.warnings) {
        this.logs.push({ extensionId: ext.id, source: "load", level: "warn", message: w, sourceUrl: "manifest.json" });
      }
      this.pendingWarnings.splice(i, 1);
    }
  }
}
