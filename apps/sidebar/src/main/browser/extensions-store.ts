import { existsSync, readFileSync, watch, type FSWatcher } from "node:fs";
import { join, resolve } from "node:path";
import type {
  BrowserActionResult,
  BrowserExtensionInfo,
  BrowserExtensionLogEntry,
  ExtensionLogLevel,
  ExtensionLogSource,
  ExtensionServiceWorkerInfo,
} from "../../shared/browser-ipc.js";
import { readJson, writeJson } from "../files.js";

const STORE_FILE = "browser-unpacked-extensions.json";
const MAX_LOGS = 400;
const CHROME_ID_RE = /^[a-p]{32}$/;
const WEBSTORE_URL_RE = /\/detail\/(?:[^/]+\/)?([a-p]{32})(?:[/?#]|$)/i;

export type ManifestCheck = { readonly ok: true } | { readonly ok: false; readonly error: string };

export interface DisabledExtensionRecord {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly path: string;
  readonly source: "unpacked" | "webstore";
  readonly manifestVersion: number;
  readonly permissions: readonly string[];
  readonly hostPermissions: readonly string[];
  readonly hasPopup: boolean;
  readonly hasOptions: boolean;
}

export interface PersistedExtensionConfig {
  readonly unpackedPaths: readonly string[];
  readonly disabled: readonly DisabledExtensionRecord[];
}

// Pure CommonJS preload scripts required by Electron's sandboxed service-worker preload loader.
// Pre-shim runs BEFORE electron-chrome-extensions freezes `chrome`; post-sync mirrors
// electron-chrome-extensions' patched `chrome.*` APIs onto Chromium 144+'s separate `globalThis.browser`.
function wrapExtPreloadCjs(fnName: string, fnBody: string): string {
  return `"use strict";
(() => {
  function ${fnName}() {
${fnBody}
  }
  const isExt =
    process.type === "service-worker" ||
    (typeof location !== "undefined" && typeof location.href === "string" && location.href.startsWith("chrome-extension://"));
  if (!isExt) return;
  if (!process.contextIsolated) { ${fnName}(); return; }
  try { require("electron").contextBridge.executeInMainWorld({ func: ${fnName} }); } catch {}
})();
`;
}

export const EXTENSION_SW_SHIM_CJS = wrapExtPreloadCjs(
  "installShims",
  `    const targets = [globalThis.chrome, globalThis.browser].filter(
      (obj, i, arr) => obj && typeof obj === "object" && arr.indexOf(obj) === i && !Object.isFrozen(obj),
    );
    if (!targets.some((obj) => obj.runtime && typeof obj.runtime.id === "string")) return;
    const makeEvent = () => {
      const listeners = new Set();
      return {
        addListener(fn) { if (typeof fn === "function") listeners.add(fn); },
        removeListener(fn) { listeners.delete(fn); },
        hasListener(fn) { return listeners.has(fn); },
        hasListeners() { return listeners.size > 0; },
      };
    };
    const commandsApi = {
      onCommand: makeEvent(),
      getAll(cb) {
        const empty = [];
        if (typeof cb === "function") { cb(empty); return; }
        return Promise.resolve(empty);
      },
    };
    for (const target of targets) {
      if (!("commands" in target) || !target.commands) {
        Object.defineProperty(target, "commands", { value: commandsApi, enumerable: true, configurable: true });
      }
    }`,
);

export const EXTENSION_BROWSER_SYNC_CJS = wrapExtPreloadCjs(
  "syncBrowserFromChrome",
  `    const c = globalThis.chrome;
    const b = globalThis.browser;
    if (!c || !b || c === b || typeof c !== "object" || typeof b !== "object" || Object.isFrozen(b)) return;
    if (!c.runtime || typeof c.runtime.id !== "string") return;
    for (const api of ["tabs", "windows", "action", "browserAction", "contextMenus", "webNavigation", "commands"]) {
      if (c[api]) {
        try { Object.defineProperty(b, api, { value: c[api], enumerable: true, configurable: true }); } catch {}
      }
    }`,
);

/**
 * Pure CommonJS frame preload scoped to Google auth origins.
 * Keeps `navigator.userAgent` / `vendor` / `userAgentData` aligned with our Firefox HTTP headers
 * across 302 redirects and OAuth callbacks without calling `webContents.setUserAgent()` mid-navigation
 * (which aborts in-flight redirects in Electron/Chromium and reloads the prior page).
 */
export function buildGoogleAuthUaPreloadCjs(firefoxUa: string): string {
  return `"use strict";
(() => {
  const UA = ${JSON.stringify(firefoxUa)};
  const apply = (ua) => {
    try {
      const proto = typeof Navigator !== "undefined" ? Navigator.prototype : null;
      if (!proto) return;
      Object.defineProperty(proto, "userAgent", { get: () => ua, configurable: true });
      Object.defineProperty(proto, "vendor", { get: () => "", configurable: true });
      Object.defineProperty(proto, "userAgentData", { get: () => undefined, configurable: true });
    } catch {}
  };
  if (!process.contextIsolated) { apply(UA); return; }
  try { require("electron").contextBridge.executeInMainWorld({ func: apply, args: [UA] }); } catch {}
})();
`;
}

export function parseExtensionIdInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (CHROME_ID_RE.test(trimmed.toLowerCase())) return trimmed.toLowerCase();
  const match = WEBSTORE_URL_RE.exec(trimmed);
  return match?.[1]?.toLowerCase() ?? null;
}

export function inspectUnpackedManifest(rawDir: string): ManifestCheck {
  const manifestPath = join(resolve(rawDir), "manifest.json");
  if (!existsSync(manifestPath)) return { ok: false, error: "Selected folder has no manifest.json" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
  } catch (err) {
    return { ok: false, error: `Invalid manifest.json: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: "manifest.json must be a JSON object" };
  }
  const mv = (parsed as Record<string, unknown>).manifest_version;
  if (mv !== 2 && mv !== 3) {
    return {
      ok: false,
      error: `Unsupported manifest_version (${typeof mv === "number" && mv ? String(mv) : "missing"})`,
    };
  }
  return { ok: true };
}

function strField(obj: Record<string, unknown> | undefined, key: string): string | null {
  const val = obj?.[key];
  return typeof val === "string" && val.length > 0 ? val : null;
}

export function readManifestPath(manifest: Record<string, unknown>, kind: "popup" | "options"): string | null {
  if (kind === "popup") {
    return strField(
      (manifest.action ?? manifest.browser_action) as Record<string, unknown> | undefined,
      "default_popup",
    );
  }
  return (
    strField(manifest, "options_page") ?? strField(manifest.options_ui as Record<string, unknown> | undefined, "page")
  );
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

export function describeExtension(
  ext: Electron.Extension,
  running: Record<number, Electron.ServiceWorkerInfo>,
  unpackedPaths: ReadonlySet<string>,
  watchingIds: ReadonlySet<string>,
  logs: ExtensionLogStore,
): BrowserExtensionInfo {
  const manifest = ext.manifest as Record<string, unknown>;
  const extPath = resolve(ext.path);
  const counts = logs.counts(ext.id);
  return {
    id: ext.id,
    name: ext.name,
    version: ext.version,
    description: typeof manifest.description === "string" ? manifest.description : "",
    path: extPath,
    source: unpackedPaths.has(extPath) ? "unpacked" : "webstore",
    enabled: true,
    watching: watchingIds.has(ext.id),
    manifestVersion: typeof manifest.manifest_version === "number" ? manifest.manifest_version : 3,
    permissions: readManifestStrings(manifest, "permissions"),
    hostPermissions: readManifestStrings(manifest, "host_permissions"),
    serviceWorker: serviceWorkerInfo(ext.id, manifest, running),
    hasPopup: readManifestPath(manifest, "popup") !== null,
    hasOptions: readManifestPath(manifest, "options") !== null,
    errorCount: counts.errors,
    warningCount: counts.warnings,
  };
}

export function buildDisabledRecord(
  ext: Electron.Extension,
  unpackedPaths: ReadonlySet<string>,
  logs: ExtensionLogStore,
): DisabledExtensionRecord {
  const {
    enabled: _e,
    watching: _w,
    serviceWorker: _s,
    errorCount: _ec,
    warningCount: _wc,
    ...record
  } = describeExtension(ext, {}, unpackedPaths, new Set(), logs);
  return record;
}

function isDisabledRecord(value: unknown): value is DisabledExtensionRecord {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  return typeof r.id === "string" && typeof r.name === "string" && typeof r.path === "string";
}

const EMPTY_CONFIG: PersistedExtensionConfig = { unpackedPaths: [], disabled: [] };

export function loadExtensionConfig(userDataDir: string): PersistedExtensionConfig {
  return readJson(join(userDataDir, STORE_FILE), EMPTY_CONFIG, (raw) => {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return EMPTY_CONFIG;
    const obj = raw as { unpackedPaths?: unknown; disabled?: unknown };
    const unpackedPaths = Array.isArray(obj.unpackedPaths)
      ? [
          ...new Set(
            obj.unpackedPaths.filter((v): v is string => typeof v === "string" && v.length > 0).map((p) => resolve(p)),
          ),
        ]
      : [];
    const disabled = Array.isArray(obj.disabled) ? obj.disabled.filter(isDisabledRecord) : [];
    return { unpackedPaths, disabled };
  });
}

export function saveExtensionConfig(userDataDir: string, config: PersistedExtensionConfig): void {
  const uniquePaths = [...new Set(config.unpackedPaths.map((p) => resolve(p)))];
  writeJson(join(userDataDir, STORE_FILE), { unpackedPaths: uniquePaths, disabled: config.disabled }, { pretty: true });
}

export function disabledToInfo(rec: DisabledExtensionRecord, logs: ExtensionLogStore): BrowserExtensionInfo {
  const counts = logs.counts(rec.id);
  return {
    ...rec,
    enabled: false,
    watching: false,
    serviceWorker: { status: "none", versionId: null, scope: null, scriptUrl: null },
    errorCount: counts.errors,
    warningCount: counts.warnings,
  };
}

export function parseLoadWarning(message: string): { path: string; warnings: string[] } | null {
  const header = /(?:Warnings|Errors while) loading extension (?:at|from) (.+?):/.exec(message);
  if (!header?.[1]) return null;
  const path = resolve(header[1].trim());
  const warnings = message
    .split("\n")
    .slice(1)
    .map((line) => line.replace(/^\s*[-*•]?\s*/, "").trim())
    .filter((line) => line.length > 0);
  return { path, warnings: warnings.length > 0 ? warnings : [message.trim()] };
}

export function normalizeLogLevel(level: number | string): ExtensionLogLevel {
  if (typeof level === "string") {
    const lower = level.toLowerCase();
    if (lower === "error") return "error";
    if (lower === "warning" || lower === "warn") return "warn";
    if (lower === "info") return "info";
    return "log";
  }
  if (level >= 3) return "error";
  if (level === 2) return "warn";
  if (level === 1) return "info";
  return "log";
}

export function extensionIdFromUrl(url: string | undefined): string | null {
  if (!url) return null;
  const m = /^chrome-extension:\/\/([a-p]{32})\b/i.exec(url);
  return m?.[1]?.toLowerCase() ?? null;
}

export class ExtensionLogStore {
  private entries: BrowserExtensionLogEntry[] = [];
  private seq = 0;

  push(input: {
    extensionId: string;
    source: ExtensionLogSource;
    level: ExtensionLogLevel;
    message: string;
    sourceUrl?: string;
    lineNumber?: number;
  }): BrowserExtensionLogEntry {
    const entry: BrowserExtensionLogEntry = {
      id: `extlog-${++this.seq}`,
      extensionId: input.extensionId,
      at: Date.now(),
      source: input.source,
      level: input.level,
      message: input.message,
      sourceUrl: input.sourceUrl ?? "",
      lineNumber: input.lineNumber ?? 0,
    };
    this.entries.push(entry);
    if (this.entries.length > MAX_LOGS) this.entries.splice(0, this.entries.length - MAX_LOGS);
    return entry;
  }

  list(extensionId?: string): BrowserExtensionLogEntry[] {
    return extensionId ? this.entries.filter((e) => e.extensionId === extensionId) : [...this.entries];
  }

  counts(extensionId: string): { errors: number; warnings: number } {
    let errors = 0;
    let warnings = 0;
    for (const entry of this.entries) {
      if (entry.extensionId !== extensionId) continue;
      if (entry.level === "error") errors += 1;
      else if (entry.level === "warn") warnings += 1;
    }
    return { errors, warnings };
  }

  clear(extensionId?: string): void {
    this.entries = extensionId ? this.entries.filter((e) => e.extensionId !== extensionId) : [];
  }
}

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
    this.watchers.get(extensionId)?.close();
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

export interface ScreenRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const POPUP_INSET_PX = 8;

function clampAxis(pos: number, size: number, min: number, max: number): number {
  const hi = max - size;
  if (hi < min) return Math.round(min);
  return Math.round(Math.max(min, Math.min(pos, hi)));
}

/**
 * Clamp an extension popup (`PopupView`) inside its host window & display workArea so it never
 * spills past Context's edge underneath the always-on-top Accessibility sidebar strip.
 */
export function clampExtensionPopupPosition(
  pos: { readonly x: number; readonly y: number },
  size: { readonly width: number; readonly height: number },
  parentBounds: ScreenRect,
  workArea: ScreenRect,
): { readonly x: number; readonly y: number } {
  const minX = Math.max(parentBounds.x + POPUP_INSET_PX, workArea.x + POPUP_INSET_PX);
  const maxX = Math.min(
    parentBounds.x + parentBounds.width - POPUP_INSET_PX,
    workArea.x + workArea.width - POPUP_INSET_PX,
  );
  const fitsParentX = maxX - minX >= size.width;
  const x = fitsParentX
    ? clampAxis(pos.x, size.width, minX, maxX)
    : clampAxis(pos.x, size.width, workArea.x + POPUP_INSET_PX, workArea.x + workArea.width - POPUP_INSET_PX);

  const minY = workArea.y + POPUP_INSET_PX;
  const maxY = workArea.y + workArea.height - POPUP_INSET_PX;
  const y = clampAxis(pos.y, size.height, minY, maxY);
  return { x, y };
}

/**
 * Compute initial bounds for `chrome.windows.create(...)` extension popouts (e.g. Bitwarden unlock
 * or passkey windows) inside the un-obscured host window bounds so they never open under the sidebar.
 */
export function computeExtensionWindowBounds(
  requested: {
    readonly left?: number;
    readonly top?: number;
    readonly width?: number;
    readonly height?: number;
  },
  hostBounds: ScreenRect | null,
  workArea: ScreenRect,
): ScreenRect {
  const width = Math.max(240, Math.round(typeof requested.width === "number" ? requested.width : 420));
  const height = Math.max(200, Math.round(typeof requested.height === "number" ? requested.height : 620));
  const anchor = hostBounds ?? workArea;
  const rawX = typeof requested.left === "number" ? requested.left : anchor.x + Math.round((anchor.width - width) / 2);
  const rawY = typeof requested.top === "number" ? requested.top : anchor.y + Math.round((anchor.height - height) / 2);
  const clamped = clampExtensionPopupPosition({ x: rawX, y: rawY }, { width, height }, anchor, workArea);
  return { x: clamped.x, y: clamped.y, width, height };
}
