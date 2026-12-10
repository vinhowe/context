// Read-only Chrome profile discovery and preview scanning (never prompts macOS Keychain).
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { BrowserPermissionDecision, BrowserPermissionKind } from "../../shared/browser-overlay.js";
import type {
  ChromeImportBookmark,
  ChromeImportBookmarkFolder,
  ChromeImportCookieDomain,
  ChromeImportExtensionItem,
  ChromeImportHistorySummary,
  ChromeImportPermissionItem,
  ChromeProfilePreview,
  ChromeProfileSummary,
} from "../../shared/chrome-import.js";
import {
  defaultChromeUserDataDir,
  querySqliteJson,
  unixMsToChromeMicros,
  withSqliteSnapshot,
} from "./chrome-crypto.js";
import { originOfUrl } from "./permissions.js";

const MULTI_PART_TLDS = new Set(["co.uk", "org.uk", "ac.uk", "gov.uk", "com.au", "edu.au", "co.jp", "ne.jp", "com.br"]);
const CHROME_EXT_ID_RE = /^[a-p]{32}$/;
const MSG_PLACEHOLDER_RE = /^__MSG_([A-Za-z0-9_@]+)__$/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const DAY_MS = 86_400_000;

const CHROME_PERMISSION_KEYS: readonly { readonly chromeKey: string; readonly kind: BrowserPermissionKind }[] = [
  { chromeKey: "media_stream_camera", kind: "media" },
  { chromeKey: "media_stream_mic", kind: "media" },
  { chromeKey: "notifications", kind: "notifications" },
  { chromeKey: "clipboard", kind: "clipboard-read" },
  { chromeKey: "window_management", kind: "window-management" },
];

function readJsonSafe(filePath: string): unknown {
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as unknown;
  } catch {
    return null;
  }
}

/** Group cookie hosts into readable registrable domains (`mail.google.com` + `.google.com` -> `google.com`). */
export function normalizeCookieGroupDomain(hostKey: string): string {
  const host = hostKey.trim().toLowerCase().replace(/^\.+/, "");
  if (!host || host === "localhost" || IPV4_RE.test(host) || host.includes(":")) return host;
  const parts = host.split(".").filter(Boolean);
  if (parts.length <= 2) return host;
  const lastTwo = parts.slice(-2).join(".");
  if (MULTI_PART_TLDS.has(lastTwo) && parts.length >= 3) return parts.slice(-3).join(".");
  return lastTwo;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function profileNameFromCache(raw: unknown, fallback: string): string {
  if (typeof raw !== "object" || raw === null) return fallback;
  const rec = raw as { name?: unknown; shortcut_name?: unknown };
  return nonEmptyString(rec.name) ?? nonEmptyString(rec.shortcut_name) ?? fallback;
}

function readProfilesFromLocalState(chromeRoot: string): ChromeProfileSummary[] {
  const localState = readJsonSafe(join(chromeRoot, "Local State"));
  const infoCache = (localState as { profile?: { info_cache?: Record<string, unknown> } } | null)?.profile?.info_cache;
  if (!infoCache || typeof infoCache !== "object") return [];
  const found: ChromeProfileSummary[] = [];
  for (const [dirName, raw] of Object.entries(infoCache)) {
    const dir = join(chromeRoot, dirName);
    if (existsSync(dir)) found.push({ id: dirName, name: profileNameFromCache(raw, dirName), path: dir });
  }
  return found;
}

function compareProfiles(a: ChromeProfileSummary, b: ChromeProfileSummary): number {
  if (a.id === "Default") return -1;
  if (b.id === "Default") return 1;
  return a.name.localeCompare(b.name);
}

export function discoverChromeProfiles(chromeRoot = defaultChromeUserDataDir()): ChromeProfileSummary[] {
  if (!existsSync(chromeRoot)) return [];
  const found = readProfilesFromLocalState(chromeRoot);
  if (found.length === 0 && existsSync(join(chromeRoot, "Default"))) {
    found.push({ id: "Default", name: "Default", path: join(chromeRoot, "Default") });
  }
  return found.sort(compareProfiles);
}

function readLocaleMessage(extDir: string, locale: string, key: string): string | null {
  const parsed = readJsonSafe(join(extDir, "_locales", locale, "messages.json"));
  if (typeof parsed !== "object" || parsed === null) return null;
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (k.toLowerCase() !== lower || typeof v !== "object" || v === null) continue;
    const msg = (v as { message?: unknown }).message;
    if (typeof msg === "string" && msg.trim()) return msg.trim();
  }
  return null;
}

export function resolveChromeMessage(extDir: string, raw: string, defaultLocale?: string): string {
  const match = MSG_PLACEHOLDER_RE.exec(raw.trim());
  if (!match?.[1]) return raw;
  const key = match[1];
  const candidates = [defaultLocale, "en", "en_US", "en_GB"].filter((x): x is string => Boolean(x));
  for (const locale of candidates) {
    const resolved = readLocaleMessage(extDir, locale, key);
    if (resolved) return resolved;
  }
  return raw;
}

function compareVersionSegments(a: string, b: string): number {
  const pa = a.split(/[._-]/).map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(/[._-]/).map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return a.localeCompare(b);
}

function latestExtensionVersionDir(extRoot: string): string | null {
  let entries: string[];
  try {
    entries = readdirSync(extRoot).filter((name) => {
      try {
        return statSync(join(extRoot, name)).isDirectory() && existsSync(join(extRoot, name, "manifest.json"));
      } catch {
        return false;
      }
    });
  } catch {
    return null;
  }
  entries.sort(compareVersionSegments);
  const latest = entries.at(-1);
  return latest ? join(extRoot, latest) : null;
}

export function extensionStorageRelPaths(extId: string): readonly string[] {
  return [
    join("Local Extension Settings", extId),
    join("Sync Extension Settings", extId),
    join("IndexedDB", `chrome-extension_${extId}_0.indexeddb.leveldb`),
    join("IndexedDB", `chrome-extension_${extId}_0.indexeddb.blob`),
  ];
}

function parseChromeExtensionEntry(
  profileDir: string,
  id: string,
  installedIds: ReadonlySet<string>,
): ChromeImportExtensionItem | null {
  const versionDir = latestExtensionVersionDir(join(profileDir, "Extensions", id));
  if (!versionDir) return null;
  const manifest = readJsonSafe(join(versionDir, "manifest.json"));
  if (typeof manifest !== "object" || manifest === null) return null;
  const m = manifest as Record<string, unknown>;
  const defaultLocale = typeof m.default_locale === "string" ? m.default_locale : undefined;
  const rawName = typeof m.name === "string" ? m.name : id;
  const rawDesc = typeof m.description === "string" ? m.description : "";
  const version = typeof m.version === "string" ? m.version : "0.0.0";
  const manifestVersion = typeof m.manifest_version === "number" ? m.manifest_version : 3;
  return {
    id,
    name: resolveChromeMessage(versionDir, rawName, defaultLocale),
    version,
    manifestVersion,
    description: resolveChromeMessage(versionDir, rawDesc, defaultLocale),
    sourceDir: versionDir,
    alreadyInstalled: installedIds.has(id),
    hasStorage: extensionStorageRelPaths(id).some((rel) => existsSync(join(profileDir, rel))),
  };
}

export function scanChromeExtensions(
  profileDir: string,
  installedIds: ReadonlySet<string>,
): ChromeImportExtensionItem[] {
  const root = join(profileDir, "Extensions");
  if (!existsSync(root)) return [];
  const items: ChromeImportExtensionItem[] = [];
  for (const id of readdirSync(root)) {
    if (!CHROME_EXT_ID_RE.test(id)) continue;
    const parsed = parseChromeExtensionEntry(profileDir, id, installedIds);
    if (parsed) items.push(parsed);
  }
  return items.sort((a, b) => a.name.localeCompare(b.name));
}

function scanChromeCookieDomains(profileDir: string): { domains: ChromeImportCookieDomain[]; total: number } {
  const dbPath = join(profileDir, "Cookies");
  if (!existsSync(dbPath)) return { domains: [], total: 0 };
  const rows = withSqliteSnapshot(dbPath, (snap) =>
    querySqliteJson<{ host_key: string; cnt: number; sec: number }>(
      snap,
      "SELECT host_key, COUNT(*) AS cnt, SUM(CASE WHEN is_secure != 0 THEN 1 ELSE 0 END) AS sec FROM cookies GROUP BY host_key;",
    ),
  );
  const grouped = new Map<string, { cookieCount: number; secureCount: number; hosts: Set<string> }>();
  let total = 0;
  for (const row of rows) {
    if (!row.host_key) continue;
    const count = Number(row.cnt) || 0;
    const sec = Number(row.sec) || 0;
    total += count;
    const domain = normalizeCookieGroupDomain(row.host_key);
    const acc = grouped.get(domain) ?? { cookieCount: 0, secureCount: 0, hosts: new Set<string>() };
    acc.cookieCount += count;
    acc.secureCount += sec;
    acc.hosts.add(row.host_key);
    grouped.set(domain, acc);
  }
  const domains: ChromeImportCookieDomain[] = [...grouped.entries()]
    .map(([domain, acc]) => ({
      domain,
      cookieCount: acc.cookieCount,
      secureCount: acc.secureCount,
      hosts: [...acc.hosts].sort(),
    }))
    .sort((a, b) => b.cookieCount - a.cookieCount || a.domain.localeCompare(b.domain));
  return { domains, total };
}

function isHttpUrl(url: string): boolean {
  return url.startsWith("https://") || url.startsWith("http://");
}

function parseBookmarkChild(
  child: unknown,
  direct: ChromeImportBookmark[],
  subFolders: Record<string, unknown>[],
): void {
  if (typeof child !== "object" || child === null) return;
  const c = child as Record<string, unknown>;
  if (c.type === "url" && typeof c.url === "string" && isHttpUrl(c.url)) {
    direct.push({ title: nonEmptyString(c.name) ?? c.url, url: c.url });
  } else if (c.type === "folder") {
    subFolders.push(c);
  }
}

function dedupeBookmarksByUrl(items: readonly ChromeImportBookmark[]): ChromeImportBookmark[] {
  const seen = new Set<string>();
  const out: ChromeImportBookmark[] = [];
  for (const bm of items) {
    if (seen.has(bm.url)) continue;
    seen.add(bm.url);
    out.push(bm);
  }
  return out;
}

function buildBookmarkFolder(
  rec: { id?: unknown; name?: unknown },
  pathParts: readonly string[],
  direct: ChromeImportBookmark[],
): ChromeImportBookmarkFolder {
  const folderPath = pathParts.join(" / ");
  return {
    id: nonEmptyString(rec.id) ?? folderPath,
    title: nonEmptyString(rec.name) ?? pathParts.at(-1) ?? "Bookmarks",
    path: folderPath,
    bookmarks: dedupeBookmarksByUrl(direct),
  };
}

function collectBookmarkFolders(node: unknown, pathParts: readonly string[], out: ChromeImportBookmarkFolder[]): void {
  if (typeof node !== "object" || node === null) return;
  const rec = node as { id?: unknown; name?: unknown; children?: unknown };
  if (!Array.isArray(rec.children)) return;
  const direct: ChromeImportBookmark[] = [];
  const subFolders: Record<string, unknown>[] = [];
  for (const child of rec.children) parseBookmarkChild(child, direct, subFolders);
  if (direct.length > 0) out.push(buildBookmarkFolder(rec, pathParts, direct));
  for (const sub of subFolders) {
    collectBookmarkFolders(sub, [...pathParts, nonEmptyString(sub.name) ?? "Folder"], out);
  }
}

export function scanChromeBookmarks(profileDir: string): { folders: ChromeImportBookmarkFolder[]; total: number } {
  const parsed = readJsonSafe(join(profileDir, "Bookmarks"));
  const roots = (parsed as { roots?: Record<string, unknown> } | null)?.roots;
  if (!roots || typeof roots !== "object") return { folders: [], total: 0 };
  const folders: ChromeImportBookmarkFolder[] = [];
  const rootSpecs: readonly [string, string][] = [
    ["bookmark_bar", "Bookmarks Bar"],
    ["other", "Other Bookmarks"],
    ["synced", "Mobile Bookmarks"],
  ];
  for (const [key, fallbackLabel] of rootSpecs) {
    const rootNode = roots[key];
    if (!rootNode) continue;
    const name =
      typeof (rootNode as { name?: unknown }).name === "string" && (rootNode as { name: string }).name.trim()
        ? (rootNode as { name: string }).name.trim()
        : fallbackLabel;
    collectBookmarkFolders(rootNode, [name], folders);
  }
  const total = folders.reduce((sum, f) => sum + f.bookmarks.length, 0);
  return { folders, total };
}

function decisionFromChromeSetting(setting: unknown): BrowserPermissionDecision | null {
  if (setting === 1) return "allow";
  if (setting === 2) return "block";
  return null;
}

function collectPermissionBucket(
  bucket: unknown,
  kind: BrowserPermissionKind,
  merged: Map<string, ChromeImportPermissionItem>,
): void {
  if (typeof bucket !== "object" || bucket === null) return;
  for (const [pattern, entry] of Object.entries(bucket as Record<string, unknown>)) {
    const decision = decisionFromChromeSetting((entry as { setting?: unknown } | null)?.setting);
    const origin = originOfUrl(pattern.split(",")[0] ?? "");
    if (!decision || !origin) continue;
    const key = `${origin}|${kind}`;
    if (!merged.has(key) || decision === "allow") merged.set(key, { origin, permission: kind, decision });
  }
}

function scanChromePermissions(profileDir: string): ChromeImportPermissionItem[] {
  const prefs = readJsonSafe(join(profileDir, "Preferences"));
  const exceptions = (prefs as { profile?: { content_settings?: { exceptions?: Record<string, unknown> } } } | null)
    ?.profile?.content_settings?.exceptions;
  if (!exceptions || typeof exceptions !== "object") return [];
  const merged = new Map<string, ChromeImportPermissionItem>();
  for (const { chromeKey, kind } of CHROME_PERMISSION_KEYS) {
    collectPermissionBucket(exceptions[chromeKey], kind, merged);
  }
  return [...merged.values()].sort(
    (a, b) => a.origin.localeCompare(b.origin) || a.permission.localeCompare(b.permission),
  );
}

function asCount(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function scanChromeHistorySummary(profileDir: string, nowMs = Date.now()): ChromeImportHistorySummary {
  const dbPath = join(profileDir, "History");
  if (!existsSync(dbPath)) return { totalUrls: 0, last7Days: 0, last30Days: 0, last90Days: 0 };
  const t7 = unixMsToChromeMicros(nowMs - 7 * DAY_MS);
  const t30 = unixMsToChromeMicros(nowMs - 30 * DAY_MS);
  const t90 = unixMsToChromeMicros(nowMs - 90 * DAY_MS);
  const rows = withSqliteSnapshot(dbPath, (snap) =>
    querySqliteJson<{ total: number; d7: number; d30: number; d90: number }>(
      snap,
      `SELECT COUNT(*) AS total,
        SUM(CASE WHEN last_visit_time >= ${t7} THEN 1 ELSE 0 END) AS d7,
        SUM(CASE WHEN last_visit_time >= ${t30} THEN 1 ELSE 0 END) AS d30,
        SUM(CASE WHEN last_visit_time >= ${t90} THEN 1 ELSE 0 END) AS d90
      FROM urls WHERE url LIKE 'http://%' OR url LIKE 'https://%';`,
    ),
  );
  const r = rows[0];
  return {
    totalUrls: asCount(r?.total),
    last7Days: asCount(r?.d7),
    last30Days: asCount(r?.d30),
    last90Days: asCount(r?.d90),
  };
}

export function previewChromeProfile(
  profileId: string,
  installedExtensionIds: ReadonlySet<string>,
  chromeRoot = defaultChromeUserDataDir(),
  nowMs = Date.now(),
): ChromeProfilePreview | null {
  const profile = discoverChromeProfiles(chromeRoot).find((p) => p.id === profileId);
  if (!profile) return null;
  const warnings: string[] = [];
  let cookies: { domains: ChromeImportCookieDomain[]; total: number } = { domains: [], total: 0 };
  let history: ChromeImportHistorySummary = { totalUrls: 0, last7Days: 0, last30Days: 0, last90Days: 0 };
  try {
    cookies = scanChromeCookieDomains(profile.path);
  } catch (err) {
    warnings.push(`Cookies scan failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    history = scanChromeHistorySummary(profile.path, nowMs);
  } catch (err) {
    warnings.push(`History scan failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  const extensions = scanChromeExtensions(profile.path, installedExtensionIds);
  const bookmarks = scanChromeBookmarks(profile.path);
  const permissions = scanChromePermissions(profile.path);
  return {
    profile,
    cookies: cookies.domains,
    totalCookies: cookies.total,
    extensions,
    bookmarkFolders: bookmarks.folders,
    totalBookmarks: bookmarks.total,
    permissions,
    history,
    warnings,
  };
}
