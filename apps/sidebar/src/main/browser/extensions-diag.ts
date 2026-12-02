import { resolve } from "node:path";
import { app, BrowserWindow, net, type Session, type WebContents } from "electron";
import type {
  BrowserExtensionInfo,
  BrowserExtensionLogEntry,
  ExtensionServiceWorkerInfo,
} from "../../shared/browser-ipc.js";
import { extensionIdFromUrl, normalizeLogLevel, parseLoadWarning, type ExtensionLogStore } from "./extensions-store.js";

interface CdpTarget {
  readonly type?: string;
  readonly url?: string;
  readonly devtoolsFrontendUrl?: string;
}

export function firstUrl(url: string | string[] | undefined): string | undefined {
  if (typeof url === "string") return url;
  return Array.isArray(url) ? url[0] : undefined;
}

export function popupBounds(details: chrome.windows.CreateData): {
  width: number;
  height: number;
  x?: number;
  y?: number;
} {
  return {
    width: typeof details.width === "number" ? details.width : 420,
    height: typeof details.height === "number" ? details.height : 620,
    ...(typeof details.left === "number" ? { x: details.left } : {}),
    ...(typeof details.top === "number" ? { y: details.top } : {}),
  };
}

function strField(obj: Record<string, unknown> | undefined, key: string): string | null {
  const val = obj?.[key];
  return typeof val === "string" && val.length > 0 ? val : null;
}

export function readManifestPath(manifest: Record<string, unknown>, kind: "popup" | "options"): string | null {
  if (kind === "popup") {
    const action = (manifest.action ?? manifest.browser_action) as Record<string, unknown> | undefined;
    return strField(action, "default_popup");
  }
  const direct = strField(manifest, "options_page");
  if (direct) return direct;
  return strField(manifest.options_ui as Record<string, unknown> | undefined, "page");
}

function readManifestStrings(manifest: Record<string, unknown>, key: string): string[] {
  const val = manifest[key];
  return Array.isArray(val) ? val.filter((x): x is string => typeof x === "string") : [];
}

function serviceWorkerInfo(
  extId: string,
  manifest: Record<string, unknown>,
  running: Record<number, Electron.ServiceWorkerInfo>,
): ExtensionServiceWorkerInfo {
  const bg = manifest.background as Record<string, unknown> | undefined;
  const swScript = typeof bg?.service_worker === "string" ? bg.service_worker : null;
  const scope = `chrome-extension://${extId}/`;
  for (const [idStr, info] of Object.entries(running)) {
    if (info.scope === scope || info.scriptUrl.startsWith(scope)) {
      return { status: "running", versionId: Number(idStr), scope: info.scope, scriptUrl: info.scriptUrl };
    }
  }
  if (!swScript) return { status: "none", versionId: null, scope: null, scriptUrl: null };
  return { status: "stopped", versionId: null, scope, scriptUrl: `${scope}${swScript}` };
}

export interface DescribeExtensionOpts {
  readonly ext: Electron.Extension;
  readonly running: Record<number, Electron.ServiceWorkerInfo>;
  readonly unpackedPaths: ReadonlySet<string>;
  readonly watchingIds: ReadonlySet<string>;
  readonly logs: ExtensionLogStore;
}

export function describeExtension(o: DescribeExtensionOpts): BrowserExtensionInfo {
  const manifest = o.ext.manifest as Record<string, unknown>;
  const extPath = resolve(o.ext.path);
  const counts = o.logs.counts(o.ext.id);
  return {
    id: o.ext.id,
    name: o.ext.name,
    version: o.ext.version,
    description: typeof manifest.description === "string" ? manifest.description : "",
    path: extPath,
    source: o.unpackedPaths.has(extPath) ? "unpacked" : "webstore",
    enabled: true,
    watching: o.watchingIds.has(o.ext.id),
    manifestVersion: typeof manifest.manifest_version === "number" ? manifest.manifest_version : 3,
    permissions: readManifestStrings(manifest, "permissions"),
    hostPermissions: readManifestStrings(manifest, "host_permissions"),
    serviceWorker: serviceWorkerInfo(o.ext.id, manifest, o.running),
    hasPopup: readManifestPath(manifest, "popup") !== null,
    hasOptions: readManifestPath(manifest, "options") !== null,
    errorCount: counts.errors,
    warningCount: counts.warnings,
  };
}

function toWorkerInspectorUrl(frontendUrl: string, port: string): string {
  const workerPath = frontendUrl.replace(/\/devtools\/inspector\.html\b/, "/devtools/worker_app.html");
  const full = workerPath.startsWith("http") ? workerPath : `http://127.0.0.1:${port}${workerPath}`;
  if (full.includes("panel=")) return full;
  return `${full}${full.includes("?") ? "&" : "?"}panel=console`;
}

export async function findServiceWorkerInspectorUrl(extId: string): Promise<string | null> {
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
    return toWorkerInspectorUrl(match.devtoolsFrontendUrl, port);
  } catch {
    return null;
  }
}

export function openInspectorWindow(title: string, url: string, onClosed: () => void): BrowserWindow {
  const win = new BrowserWindow({
    width: 980,
    height: 680,
    title,
    webPreferences: { sandbox: true, contextIsolation: true },
  });
  win.on("closed", onClosed);
  void win.loadURL(url);
  return win;
}

export interface DiagnosticWatcherDeps {
  readonly browserSession: Session;
  readonly logs: ExtensionLogStore;
  readonly pendingWarnings: { path: string; warnings: string[] }[];
  readonly onExtensionsChanged: () => void;
  readonly onLogAppended: (entry: BrowserExtensionLogEntry) => void;
  readonly flushWarningsFor: (ext: Electron.Extension) => void;
}

function extIdForVersion(browserSession: Session, versionId: number): string | null {
  try {
    const info = browserSession.serviceWorkers.getInfoFromVersionID(versionId);
    return extensionIdFromUrl(info.scope) ?? extensionIdFromUrl(info.scriptUrl);
  } catch {
    return null;
  }
}

function createWebContentsConsoleHandler(deps: DiagnosticWatcherDeps) {
  return (_e: Electron.Event, wc: WebContents) => {
    if (wc.session !== deps.browserSession) return;
    wc.on("console-message", (ev) => {
      const pageUrl = wc.getURL();
      // Check ev.sourceId first so content-script logs/errors on https:// tabs are attributed properly.
      const sourceExtId = extensionIdFromUrl(ev.sourceId);
      const pageExtId = extensionIdFromUrl(pageUrl);
      const extId = sourceExtId ?? pageExtId;
      if (!extId) return;
      const source = pageExtId ? (pageUrl.includes("popup") ? "popup" : "page") : "page";
      const entry = deps.logs.push({
        extensionId: extId,
        source,
        level: normalizeLogLevel(ev.level),
        message: ev.message,
        sourceUrl: ev.sourceId || pageUrl,
        lineNumber: ev.lineNumber,
      });
      deps.onLogAppended(entry);
    });
  };
}

function createLoadWarningHandler(deps: DiagnosticWatcherDeps) {
  return (warning: Error) => {
    if (warning.name !== "ExtensionLoadWarning") return;
    const parsed = parseLoadWarning(warning.message);
    if (!parsed) return;
    const ext = deps.browserSession.extensions.getAllExtensions().find((e) => resolve(e.path) === parsed.path);
    if (!ext) {
      deps.pendingWarnings.push(parsed);
      return;
    }
    for (const w of parsed.warnings) {
      const entry = deps.logs.push({
        extensionId: ext.id,
        source: "load",
        level: "warn",
        message: w,
        sourceUrl: "manifest.json",
      });
      deps.onLogAppended(entry);
    }
  };
}

export function installDiagnosticWatchers(deps: DiagnosticWatcherDeps): () => void {
  const { browserSession, logs, onExtensionsChanged, onLogAppended, flushWarningsFor } = deps;
  const onLoaded = (_e: Electron.Event, ext: Electron.Extension) => {
    flushWarningsFor(ext);
    onExtensionsChanged();
  };
  const onSwConsole = (_e: Electron.Event, d: Electron.MessageDetails) => {
    const extId = extensionIdFromUrl(d.sourceUrl) ?? extIdForVersion(browserSession, d.versionId);
    if (!extId) return;
    const entry = logs.push({
      extensionId: extId,
      source: "service-worker",
      level: normalizeLogLevel(d.level),
      message: d.message,
      sourceUrl: d.sourceUrl,
      lineNumber: d.lineNumber,
    });
    onLogAppended(entry);
  };
  const onWebContentsCreated = createWebContentsConsoleHandler(deps);
  const onWarning = createLoadWarningHandler(deps);

  browserSession.extensions.on("extension-loaded", onLoaded);
  browserSession.extensions.on("extension-unloaded", onExtensionsChanged);
  browserSession.serviceWorkers.on("registration-completed", onExtensionsChanged);
  browserSession.serviceWorkers.on("running-status-changed", onExtensionsChanged);
  browserSession.serviceWorkers.on("console-message", onSwConsole);
  app.on("web-contents-created", onWebContentsCreated);
  process.on("warning", onWarning);

  return () => {
    browserSession.extensions.removeListener("extension-loaded", onLoaded);
    browserSession.extensions.removeListener("extension-unloaded", onExtensionsChanged);
    browserSession.serviceWorkers.removeListener("registration-completed", onExtensionsChanged);
    browserSession.serviceWorkers.removeListener("running-status-changed", onExtensionsChanged);
    browserSession.serviceWorkers.removeListener("console-message", onSwConsole);
    app.removeListener("web-contents-created", onWebContentsCreated);
    process.removeListener("warning", onWarning);
  };
}
