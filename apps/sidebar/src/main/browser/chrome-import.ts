// Executes granular Chrome profile imports (cookies, extensions, bookmarks, history, permissions) into Context.
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { CookiesSetDetails, Session } from "electron";
import type {
  BrowserHistoryEntry,
  ChromeImportBookmark,
  ChromeImportReport,
  ChromeImportRequest,
} from "../../shared/chrome-import.js";
import {
  chromeTimeToUnixMs,
  chromeTimeToUnixSeconds,
  decryptChromeCookieValue,
  defaultChromeUserDataDir,
  deriveMacChromeKey,
  querySqliteJson,
  readChromeCookiesMetaVersion,
  readChromeSafeStoragePassword,
  unixMsToChromeMicros,
  withSqliteSnapshot,
} from "./chrome-crypto.js";
import {
  discoverChromeProfiles,
  extensionStorageRelPaths,
  normalizeCookieGroupDomain,
  scanChromeBookmarks,
  scanChromeExtensions,
} from "./chrome-inspect.js";
import type { BrowserHistoryStore } from "./history-store.js";
import type { BrowserPermissionStore } from "./permissions.js";

const DAY_MS = 86_400_000;

export interface ChromeCookieRow {
  readonly host_key: string;
  readonly name: string;
  readonly value: string;
  readonly encrypted_hex: string;
  readonly path: string;
  readonly expires_utc: number;
  readonly is_secure: number;
  readonly is_httponly: number;
  readonly has_expires: number;
  readonly samesite: number;
}

export interface ChromeImportDeps {
  readonly userDataDir: string;
  readonly browserSession: Session;
  readonly permissions: BrowserPermissionStore;
  readonly history: BrowserHistoryStore;
  readonly importBookmarkTabs: (
    items: readonly ChromeImportBookmark[],
    mode: "pin" | "tabs",
  ) => { imported: number; skipped: number };
  readonly onExtensionsChanged: () => void;
  readonly chromeRoot?: string;
  readonly readKeychainPassword?: () => string;
  readonly nowMs?: number;
}

function mapChromeSameSite(raw: number): CookiesSetDetails["sameSite"] {
  if (raw === 0) return "no_restriction";
  if (raw === 1) return "lax";
  if (raw === 2) return "strict";
  return "unspecified";
}

function isSecureCookieRow(row: ChromeCookieRow): boolean {
  return row.is_secure !== 0 || row.name.startsWith("__Secure-") || row.name.startsWith("__Host-");
}

function isHostOnlyCookieRow(row: ChromeCookieRow): boolean {
  return !row.host_key.startsWith(".") || row.name.startsWith("__Host-");
}

function normalizeCookiePath(rawPath: string): string {
  if (!rawPath) return "/";
  return rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
}

/** Build Electron `cookies.set()` details from a Chrome cookie row and decrypted value. */
export function buildElectronCookieDetails(row: ChromeCookieRow, plainValue: string): CookiesSetDetails | null {
  const cleanHost = row.host_key.replace(/^\.+/, "");
  if (!cleanHost || !row.name) return null;
  const secure = isSecureCookieRow(row);
  const path = normalizeCookiePath(row.path);
  const expirationDate = row.has_expires !== 0 ? chromeTimeToUnixSeconds(row.expires_utc) : undefined;
  const details: CookiesSetDetails = {
    url: `${secure ? "https" : "http"}://${cleanHost}${path}`,
    name: row.name,
    value: plainValue,
    path,
    secure,
    httpOnly: row.is_httponly !== 0,
    sameSite: mapChromeSameSite(row.samesite),
  };
  if (!isHostOnlyCookieRow(row)) details.domain = row.host_key;
  if (expirationDate !== undefined) details.expirationDate = expirationDate;
  return details;
}

function cookieKey(domain: string, path: string, name: string): string {
  return `${domain.toLowerCase().replace(/^\.+/, "")}|${path || "/"}|${name}`;
}

function readChromeCookiesSnapshot(
  profileDir: string,
  selectedDomains: ReadonlySet<string>,
): {
  metaVersion: number;
  rows: ChromeCookieRow[];
} {
  const dbPath = join(profileDir, "Cookies");
  if (!existsSync(dbPath)) return { metaVersion: 0, rows: [] };
  return withSqliteSnapshot(dbPath, (snap) => {
    const metaVersion = readChromeCookiesMetaVersion(snap);
    const allRows = querySqliteJson<ChromeCookieRow>(
      snap,
      `SELECT host_key, name, value, hex(encrypted_value) AS encrypted_hex, path,
        expires_utc, is_secure, is_httponly, has_expires, samesite
      FROM cookies;`,
    );
    const rows = allRows.filter((r) => selectedDomains.has(normalizeCookieGroupDomain(r.host_key)));
    return { metaVersion, rows };
  });
}

async function loadExistingCookieKeys(session: Session): Promise<Set<string>> {
  const keys = new Set<string>();
  for (const c of await session.cookies.get({})) {
    keys.add(cookieKey(c.domain ?? "", c.path ?? "/", c.name));
  }
  return keys;
}

interface CookieDecryptContext {
  readonly key: Buffer;
  readonly metaVersion: number;
  readonly session: Session;
}

async function importSingleCookieRow(row: ChromeCookieRow, ctx: CookieDecryptContext): Promise<"imported" | "failed"> {
  const plain = row.value || decryptChromeCookieValue(row.encrypted_hex, ctx.key, row.host_key, ctx.metaVersion);
  const details = plain !== null ? buildElectronCookieDetails(row, plain) : null;
  if (!details) return "failed";
  try {
    await ctx.session.cookies.set(details);
    return "imported";
  } catch {
    return "failed";
  }
}

function resolveChromeCookieKey(readPassword?: () => string): { key: Buffer } | { error: string } {
  try {
    return { key: deriveMacChromeKey((readPassword ?? readChromeSafeStoragePassword)()) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

async function importCookiesStep(
  profileDir: string,
  req: ChromeImportRequest["cookies"],
  deps: ChromeImportDeps,
): Promise<ChromeImportReport["cookies"]> {
  if (!req.enabled || req.domains.length === 0) return { imported: 0, skipped: 0, failed: 0 };
  const resolved = resolveChromeCookieKey(deps.readKeychainPassword);
  if ("error" in resolved) return { imported: 0, skipped: 0, failed: 0, error: resolved.error };
  const { metaVersion, rows } = readChromeCookiesSnapshot(profileDir, new Set(req.domains));
  const existingKeys = req.conflict === "skip" ? await loadExistingCookieKeys(deps.browserSession) : new Set<string>();
  const ctx: CookieDecryptContext = { key: resolved.key, metaVersion, session: deps.browserSession };
  const counts = { imported: 0, skipped: 0, failed: 0 };
  for (const row of rows) {
    if (existingKeys.has(cookieKey(row.host_key, row.path, row.name))) {
      counts.skipped += 1;
      continue;
    }
    counts[await importSingleCookieRow(row, ctx)] += 1;
  }
  if (counts.imported > 0) await deps.browserSession.cookies.flushStore();
  return counts;
}

function copyExtensionStorage(profileDir: string, userDataDir: string, extId: string): boolean {
  const partitionDir = join(userDataDir, "Partitions", "browser");
  let copiedAny = false;
  for (const rel of extensionStorageRelPaths(extId)) {
    const src = join(profileDir, rel);
    if (!existsSync(src)) continue;
    const dst = join(partitionDir, rel);
    mkdirSync(dirname(dst), { recursive: true });
    rmSync(dst, { recursive: true, force: true });
    cpSync(src, dst, { recursive: true, filter: (p) => basename(p) !== "LOCK" });
    copiedAny = true;
  }
  return copiedAny;
}

async function installSingleChromeExtension(
  profileDir: string,
  item: { readonly id: string; readonly sourceDir: string },
  copyStorage: boolean,
  deps: ChromeImportDeps,
): Promise<{ storageCopied: boolean }> {
  const destExtDir = join(deps.userDataDir, "browser-extensions", item.id);
  const destVersionDir = join(destExtDir, basename(item.sourceDir));
  if (deps.browserSession.extensions.getExtension(item.id)) {
    deps.browserSession.extensions.removeExtension(item.id);
  }
  rmSync(destExtDir, { recursive: true, force: true });
  mkdirSync(destExtDir, { recursive: true });
  cpSync(item.sourceDir, destVersionDir, { recursive: true });
  const storageCopied = copyStorage && copyExtensionStorage(profileDir, deps.userDataDir, item.id);
  await deps.browserSession.extensions.loadExtension(destVersionDir, { allowFileAccess: true });
  return { storageCopied };
}

async function importExtensionsStep(
  profileDir: string,
  req: ChromeImportRequest["extensions"],
  deps: ChromeImportDeps,
): Promise<ChromeImportReport["extensions"]> {
  if (!req.enabled || req.ids.length === 0) {
    return { imported: 0, skipped: 0, failed: 0, storageCopied: 0, errors: [] };
  }
  const installedIds = new Set(deps.browserSession.extensions.getAllExtensions().map((e) => e.id));
  const available = new Map(scanChromeExtensions(profileDir, installedIds).map((e) => [e.id, e]));
  let imported = 0;
  let skipped = 0;
  let failed = 0;
  let storageCopied = 0;
  const errors: string[] = [];
  for (const id of req.ids) {
    const item = available.get(id);
    if (!item) {
      skipped += 1;
      continue;
    }
    try {
      const res = await installSingleChromeExtension(profileDir, item, req.copyStorage, deps);
      if (res.storageCopied) storageCopied += 1;
      imported += 1;
    } catch (err) {
      failed += 1;
      errors.push(`${item.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (imported > 0) deps.onExtensionsChanged();
  return { imported, skipped, failed, storageCopied, errors };
}

function importBookmarksStep(
  profileDir: string,
  req: ChromeImportRequest["bookmarks"],
  deps: ChromeImportDeps,
): ChromeImportReport["bookmarks"] {
  if (!req.enabled || req.urls.length === 0) return { imported: 0, skipped: 0 };
  const wanted = new Set(req.urls);
  const { folders } = scanChromeBookmarks(profileDir);
  const chosen: ChromeImportBookmark[] = [];
  const seen = new Set<string>();
  for (const folder of folders) {
    for (const bm of folder.bookmarks) {
      if (!wanted.has(bm.url) || seen.has(bm.url)) continue;
      seen.add(bm.url);
      chosen.push(bm);
    }
  }
  return deps.importBookmarkTabs(chosen, req.mode);
}

function importHistoryStep(
  profileDir: string,
  req: ChromeImportRequest["history"],
  deps: ChromeImportDeps,
): ChromeImportReport["history"] {
  if (!req.enabled) return { imported: 0 };
  const dbPath = join(profileDir, "History");
  if (!existsSync(dbPath)) return { imported: 0 };
  const limit = Math.max(1, Math.min(4000, Math.round(req.maxEntries || 2000)));
  const minMicros = req.days > 0 ? unixMsToChromeMicros((deps.nowMs ?? Date.now()) - req.days * DAY_MS) : 0;
  const rows = withSqliteSnapshot(dbPath, (snap) =>
    querySqliteJson<{ url: string; title: string; visit_count: number; last_visit_time: number }>(
      snap,
      `SELECT url, title, visit_count, last_visit_time FROM urls
      WHERE (url LIKE 'http://%' OR url LIKE 'https://%') AND last_visit_time >= ${minMicros}
      ORDER BY last_visit_time DESC LIMIT ${limit};`,
    ),
  );
  const entries: BrowserHistoryEntry[] = rows.map((r) => ({
    url: r.url,
    title: r.title || r.url,
    visitCount: Number(r.visit_count) || 1,
    lastVisitedAt: chromeTimeToUnixMs(Number(r.last_visit_time) || 0),
  }));
  return { imported: deps.history.mergeEntries(entries) };
}

function importPermissionsStep(
  req: ChromeImportRequest["permissions"],
  deps: ChromeImportDeps,
): ChromeImportReport["permissions"] {
  if (!req.enabled || req.items.length === 0) return { imported: 0, skipped: 0 };
  let imported = 0;
  let skipped = 0;
  for (const item of req.items) {
    if (!req.overwrite && deps.permissions.getDecision(item.origin, item.permission) !== null) {
      skipped += 1;
      continue;
    }
    deps.permissions.setDecision(item.origin, item.permission, item.decision);
    imported += 1;
  }
  return { imported, skipped };
}

export async function runChromeImport(req: ChromeImportRequest, deps: ChromeImportDeps): Promise<ChromeImportReport> {
  const profile = discoverChromeProfiles(deps.chromeRoot ?? defaultChromeUserDataDir()).find(
    (p) => p.id === req.profileId,
  );
  if (!profile) {
    return {
      ok: false,
      cookies: { imported: 0, skipped: 0, failed: 0, error: `Chrome profile "${req.profileId}" not found` },
      extensions: { imported: 0, skipped: 0, failed: 0, storageCopied: 0, errors: [] },
      bookmarks: { imported: 0, skipped: 0 },
      history: { imported: 0 },
      permissions: { imported: 0, skipped: 0 },
    };
  }
  const cookies = await importCookiesStep(profile.path, req.cookies, deps);
  const extensions = await importExtensionsStep(profile.path, req.extensions, deps);
  const bookmarks = importBookmarksStep(profile.path, req.bookmarks, deps);
  const history = importHistoryStep(profile.path, req.history, deps);
  const permissions = importPermissionsStep(req.permissions, deps);
  const ok = !cookies.error && extensions.errors.length === 0;
  return { ok, cookies, extensions, bookmarks, history, permissions };
}
