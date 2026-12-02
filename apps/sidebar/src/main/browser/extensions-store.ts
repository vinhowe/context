import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { BrowserExtensionLogEntry, ExtensionLogLevel, ExtensionLogSource } from "../../shared/browser-ipc.js";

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

/** Extract a 32-char Chrome extension ID from a raw ID or Chrome Web Store URL. */
export function parseExtensionIdInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (CHROME_ID_RE.test(trimmed)) return trimmed;
  const match = WEBSTORE_URL_RE.exec(trimmed);
  return match?.[1] ? match[1].toLowerCase() : null;
}

function asObj(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function nonEmpty(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function manifestFeatures(
  m: Record<string, unknown>,
): Pick<ManifestInspection, "hasBackgroundSw" | "hasPopup" | "hasOptions"> {
  const bg = asObj(m.background);
  const action = asObj(m.action) ?? asObj(m.browser_action);
  return {
    hasBackgroundSw: nonEmpty(bg?.service_worker).length > 0,
    hasPopup: nonEmpty(action?.default_popup).length > 0,
    hasOptions: nonEmpty(m.options_page).length > 0 || asObj(m.options_ui) !== null,
  };
}

/** Validate an unpacked extension directory before handing it to Electron. */
export function inspectUnpackedManifest(dir: string): ManifestCheck {
  const manifestPath = join(dir, "manifest.json");
  if (!existsSync(manifestPath)) return { ok: false, error: "Selected folder has no manifest.json" };
  try {
    const m = asObj(JSON.parse(readFileSync(manifestPath, "utf8")));
    if (!m) return { ok: false, error: "manifest.json must be a JSON object" };
    const name = nonEmpty(m.name);
    const version = nonEmpty(m.version);
    const mv = typeof m.manifest_version === "number" ? m.manifest_version : 0;
    if (!name || !version || (mv !== 2 && mv !== 3)) {
      return { ok: false, error: "manifest.json requires name, version, and manifest_version (2 or 3)" };
    }
    return { ok: true, name, version, manifestVersion: mv, ...manifestFeatures(m) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Invalid JSON in manifest.json" };
  }
}

/** Read persisted unpacked extension paths from `<userData>/browser-unpacked-extensions.json`. */
export function loadUnpackedPaths(userDataDir: string): string[] {
  const file = join(userDataDir, STORE_FILE);
  if (!existsSync(file)) return [];
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter((v): v is string => typeof v === "string" && v.length > 0).map((p) => resolve(p));
  } catch {
    return [];
  }
}

/** Persist unpacked extension paths atomically. */
export function saveUnpackedPaths(userDataDir: string, paths: readonly string[]): void {
  mkdirSync(userDataDir, { recursive: true });
  const unique = [...new Set(paths.map((p) => resolve(p)))];
  writeFileSync(join(userDataDir, STORE_FILE), `${JSON.stringify(unique, null, 2)}\n`, "utf8");
}

/** Parse Electron's `ExtensionLoadWarning` message into `{ path, warnings }`. */
export function parseLoadWarning(message: string): { path: string; warnings: string[] } | null {
  const lines = message.split("\n").map((l) => l.trim());
  const head = /^Warnings loading extension at (.+):$/.exec(lines[0] ?? "");
  if (!head?.[1]) return null;
  const warnings = lines.slice(1).filter((l) => l.length > 0);
  return { path: resolve(head[1]), warnings };
}

/** Map Electron's numeric console level (0..3) or string level to normalized ExtensionLogLevel. */
export function normalizeLogLevel(level: number | string): ExtensionLogLevel {
  if (typeof level === "string") {
    if (level === "error") return "error";
    if (level === "warning" || level === "warn") return "warn";
    if (level === "info") return "info";
    return "log";
  }
  if (level >= 3) return "error";
  if (level === 2) return "warn";
  if (level === 1) return "info";
  return "log";
}

/** Extract extension ID from a `chrome-extension://<id>/...` URL. */
export function extensionIdFromUrl(url: string): string | null {
  const match = /^chrome-extension:\/\/([a-z0-9]+)(?:\/|$)/i.exec(url);
  return match?.[1] ?? null;
}

/** Bounded in-memory log buffer for extension runtime, service worker, popup, and load diagnostics. */
export class ExtensionLogStore {
  private entries: BrowserExtensionLogEntry[] = [];
  private seq = 0;

  push(entry: {
    extensionId: string;
    source: ExtensionLogSource;
    level: ExtensionLogLevel;
    message: string;
    sourceUrl?: string;
    lineNumber?: number;
  }): void {
    this.entries.push({
      id: `extlog-${++this.seq}`,
      extensionId: entry.extensionId,
      at: Date.now(),
      source: entry.source,
      level: entry.level,
      message: entry.message,
      sourceUrl: entry.sourceUrl ?? "",
      lineNumber: entry.lineNumber ?? 0,
    });
    if (this.entries.length > MAX_LOGS) {
      this.entries = this.entries.slice(this.entries.length - MAX_LOGS);
    }
  }

  list(): readonly BrowserExtensionLogEntry[] {
    return [...this.entries].reverse();
  }

  clear(extensionId?: string): void {
    if (!extensionId) {
      this.entries = [];
      return;
    }
    this.entries = this.entries.filter((e) => e.extensionId !== extensionId);
  }

  counts(extensionId: string): { errors: number; warnings: number } {
    let errors = 0;
    let warnings = 0;
    for (const e of this.entries) {
      if (e.extensionId !== extensionId) continue;
      if (e.level === "error") errors += 1;
      else if (e.level === "warn") warnings += 1;
    }
    return { errors, warnings };
  }
}
