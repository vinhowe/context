import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type {
  BrowserExtensionInfo,
  BrowserExtensionLogEntry,
  ExtensionLogLevel,
  ExtensionLogSource,
} from "../../shared/browser-ipc.js";

const STORE_FILE = "browser-unpacked-extensions.json";
const MAX_LOGS = 400;
const CHROME_ID_RE = /^[a-p]{32}$/;
const WEBSTORE_URL_RE = /\/detail\/(?:[^/]+\/)?([a-p]{32})(?:[/?#]|$)/i;

interface ManifestInspection {
  readonly ok: true;
  readonly name: string;
  readonly version: string;
  readonly manifestVersion: number;
  readonly hasBackgroundSw: boolean;
  readonly hasPopup: boolean;
  readonly hasOptions: boolean;
}

export type ManifestCheck = ManifestInspection | { readonly ok: false; readonly error: string };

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

export function parseExtensionIdInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (CHROME_ID_RE.test(trimmed.toLowerCase())) return trimmed.toLowerCase();
  const match = WEBSTORE_URL_RE.exec(trimmed);
  return match?.[1]?.toLowerCase() ?? null;
}

function hasNonEmptyStr(obj: Record<string, unknown> | undefined, key: string): boolean {
  const val = obj?.[key];
  return typeof val === "string" && val.length > 0;
}

function readManifestMeta(dir: string, m: Record<string, unknown>, mv: number): ManifestInspection {
  const bg = m.background as Record<string, unknown> | undefined;
  const action = (m.action ?? m.browser_action) as Record<string, unknown> | undefined;
  const optionsUi = m.options_ui as Record<string, unknown> | undefined;
  const rawName = typeof m.name === "string" ? m.name.trim() : "";
  const fallbackName = dir.split(/[\\/]/).pop() ?? "Extension";
  return {
    ok: true,
    name: rawName || fallbackName,
    version: typeof m.version === "string" ? m.version : "0.0.0",
    manifestVersion: mv,
    hasBackgroundSw: hasNonEmptyStr(bg, "service_worker"),
    hasPopup: hasNonEmptyStr(action, "default_popup"),
    hasOptions: hasNonEmptyStr(m, "options_page") || hasNonEmptyStr(optionsUi, "page"),
  };
}

function readManifestJson(dir: string): { ok: true; data: Record<string, unknown> } | { ok: false; error: string } {
  const manifestPath = join(dir, "manifest.json");
  if (!existsSync(manifestPath)) return { ok: false, error: "Selected folder has no manifest.json" };
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { ok: false, error: "manifest.json must be a JSON object" };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  } catch (err) {
    return { ok: false, error: `Invalid manifest.json: ${err instanceof Error ? err.message : String(err)}` };
  }
}

export function inspectUnpackedManifest(rawDir: string): ManifestCheck {
  const dir = resolve(rawDir);
  const loaded = readManifestJson(dir);
  if (!loaded.ok) return loaded;
  const mv = typeof loaded.data.manifest_version === "number" ? loaded.data.manifest_version : 0;
  if (mv !== 2 && mv !== 3) {
    return { ok: false, error: `Unsupported manifest_version (${mv ? String(mv) : "missing"})` };
  }
  return readManifestMeta(dir, loaded.data, mv);
}

function isDisabledRecord(value: unknown): value is DisabledExtensionRecord {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  return typeof r.id === "string" && typeof r.name === "string" && typeof r.path === "string";
}

export function loadExtensionConfig(userDataDir: string): PersistedExtensionConfig {
  const file = join(userDataDir, STORE_FILE);
  if (!existsSync(file)) return { unpackedPaths: [], disabled: [] };
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
    // Backward compatibility with legacy plain string[] format.
    if (Array.isArray(raw)) {
      const paths = [
        ...new Set(raw.filter((v): v is string => typeof v === "string" && v.length > 0).map((p) => resolve(p))),
      ];
      return { unpackedPaths: paths, disabled: [] };
    }
    if (typeof raw !== "object" || raw === null) return { unpackedPaths: [], disabled: [] };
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
  } catch {
    return { unpackedPaths: [], disabled: [] };
  }
}

export function saveExtensionConfig(userDataDir: string, config: PersistedExtensionConfig): void {
  const file = join(userDataDir, STORE_FILE);
  mkdirSync(userDataDir, { recursive: true });
  const uniquePaths = [...new Set(config.unpackedPaths.map((p) => resolve(p)))];
  writeFileSync(
    file,
    JSON.stringify({ unpackedPaths: uniquePaths, disabled: config.disabled }, null, 2) + "\n",
    "utf8",
  );
}

export function loadUnpackedPaths(userDataDir: string): string[] {
  return [...loadExtensionConfig(userDataDir).unpackedPaths];
}

export function saveUnpackedPaths(userDataDir: string, paths: readonly string[]): void {
  const existing = loadExtensionConfig(userDataDir);
  saveExtensionConfig(userDataDir, { unpackedPaths: paths, disabled: existing.disabled });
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
    if (this.entries.length > MAX_LOGS) {
      this.entries.splice(0, this.entries.length - MAX_LOGS);
    }
    return entry;
  }

  list(extensionId?: string): BrowserExtensionLogEntry[] {
    if (!extensionId) return [...this.entries];
    return this.entries.filter((e) => e.extensionId === extensionId);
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
    if (!extensionId) {
      this.entries = [];
      return;
    }
    this.entries = this.entries.filter((e) => e.extensionId !== extensionId);
  }
}
