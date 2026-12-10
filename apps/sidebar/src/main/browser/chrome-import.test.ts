import { execFileSync } from "node:child_process";
import { createCipheriv, createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CookiesSetDetails, Session } from "electron";
import { afterEach, describe, expect, it } from "vitest";
import {
  chromeTimeToUnixSeconds,
  decryptChromeCookieValue,
  deriveMacChromeKey,
  sqliteBinary,
  unixMsToChromeMicros,
} from "./chrome-crypto.js";
import { buildElectronCookieDetails, runChromeImport } from "./chrome-import.js";
import {
  discoverChromeProfiles,
  normalizeCookieGroupDomain,
  previewChromeProfile,
  resolveChromeMessage,
} from "./chrome-inspect.js";
import { BrowserHistoryStore } from "./history-store.js";
import { BrowserPermissionStore } from "./permissions.js";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeDir(prefix = "chrome-import-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function encryptChromeV10Cookie(plain: string, key: Buffer, hostKey: string, metaVersion: number): string {
  const payload =
    metaVersion >= 24
      ? Buffer.concat([createHash("sha256").update(hostKey, "utf8").digest(), Buffer.from(plain, "utf8")])
      : Buffer.from(plain, "utf8");
  const cipher = createCipheriv("aes-128-cbc", key, Buffer.alloc(16, 0x20));
  const encrypted = Buffer.concat([Buffer.from("v10", "ascii"), cipher.update(payload), cipher.final()]);
  return encrypted.toString("hex").toUpperCase();
}

const TEST_NOW_MS = Date.UTC(2026, 6, 1, 12, 0, 0);

function createFakeChromeProfile(root: string, password: string): string {
  const profileDir = join(root, "Profile 1");
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(
    join(root, "Local State"),
    JSON.stringify({ profile: { info_cache: { "Profile 1": { name: "Work" } } } }),
  );
  const key = deriveMacChromeKey(password);
  const ghHex = encryptChromeV10Cookie("gh_secret_token", key, ".github.com", 24);
  const linHex = encryptChromeV10Cookie("lin_session", key, "linear.app", 24);
  const exp = unixMsToChromeMicros(TEST_NOW_MS + 86_400_000 * 30);
  execFileSync(sqliteBinary(), [
    join(profileDir, "Cookies"),
    `CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
     INSERT INTO meta VALUES ('version', '24');
     CREATE TABLE cookies (
       host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT,
       expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, has_expires INTEGER, samesite INTEGER
     );
     INSERT INTO cookies VALUES ('.github.com', 'user_session', '', X'${ghHex}', '/', ${exp}, 1, 1, 1, 1);
     INSERT INTO cookies VALUES ('linear.app', '__Host-sid', '', X'${linHex}', '/', ${exp}, 1, 1, 1, 2);`,
  ]);

  const recentMicros = unixMsToChromeMicros(TEST_NOW_MS - 3_600_000);
  execFileSync(sqliteBinary(), [
    join(profileDir, "History"),
    `CREATE TABLE urls (url TEXT, title TEXT, visit_count INTEGER, last_visit_time INTEGER);
     INSERT INTO urls VALUES ('https://github.com/pulls', 'Pull Requests', 5, ${recentMicros});
     INSERT INTO urls VALUES ('chrome://settings', 'Settings', 1, ${recentMicros});`,
  ]);

  const extId = "nngceckbapebfimnlniiiahkandclblb";
  const extDir = join(profileDir, "Extensions", extId, "2026.1.0_0");
  mkdirSync(join(extDir, "_locales", "en"), { recursive: true });
  writeFileSync(
    join(extDir, "manifest.json"),
    JSON.stringify({
      manifest_version: 3,
      name: "__MSG_appName__",
      description: "__MSG_appDesc__",
      default_locale: "en",
      version: "2026.1.0",
    }),
  );
  writeFileSync(
    join(extDir, "_locales", "en", "messages.json"),
    JSON.stringify({
      appName: { message: "Bitwarden Password Manager" },
      appDesc: { message: "Vault extension" },
    }),
  );
  const storageDir = join(profileDir, "Local Extension Settings", extId);
  mkdirSync(storageDir, { recursive: true });
  writeFileSync(join(storageDir, "000003.log"), "vault-prefs");
  writeFileSync(join(storageDir, "LOCK"), "");
  const idbDir = join(profileDir, "IndexedDB", `chrome-extension_${extId}_0.indexeddb.leveldb`);
  mkdirSync(idbDir, { recursive: true });
  writeFileSync(join(idbDir, "000005.log"), "userstyle-data");
  writeFileSync(join(idbDir, "LOCK"), "");

  writeFileSync(
    join(profileDir, "Bookmarks"),
    JSON.stringify({
      roots: {
        bookmark_bar: {
          id: "1",
          name: "Bookmarks Bar",
          type: "folder",
          children: [
            { type: "url", name: "GitHub", url: "https://github.com" },
            { type: "url", name: "GitHub duplicate", url: "https://github.com" },
            { type: "url", name: "Mail", url: "https://mail.google.com" },
          ],
        },
      },
    }),
  );
  writeFileSync(
    join(profileDir, "Preferences"),
    JSON.stringify({
      profile: {
        content_settings: {
          exceptions: {
            notifications: { "https://linear.app:443,*": { setting: 1 } },
            media_stream_camera: { "https://meet.google.com:443,*": { setting: 2 } },
          },
        },
      },
    }),
  );
  return extId;
}

describe("chrome-crypto & chrome-inspect", () => {
  it("decrypts both v23 and v24 (SHA256-prefixed) macOS Chrome cookies", () => {
    const key = deriveMacChromeKey("test-safe-storage-pw");
    const hex23 = encryptChromeV10Cookie("legacy-val", key, ".example.com", 23);
    const hex24 = encryptChromeV10Cookie("modern-val", key, ".example.com", 24);
    expect(decryptChromeCookieValue(hex23, key, ".example.com", 23)).toBe("legacy-val");
    expect(decryptChromeCookieValue(hex24, key, ".example.com", 24)).toBe("modern-val");
    expect(decryptChromeCookieValue(hex24, key, ".wrong-host.com", 24)).toBeNull();
  });

  it("normalizes cookie domains and resolves _locales messages", () => {
    expect(normalizeCookieGroupDomain(".mail.google.com")).toBe("google.com");
    expect(normalizeCookieGroupDomain("bbc.co.uk")).toBe("bbc.co.uk");
    expect(normalizeCookieGroupDomain("localhost")).toBe("localhost");
    const extDir = makeDir("ext-msg-");
    mkdirSync(join(extDir, "_locales", "en"), { recursive: true });
    writeFileSync(join(extDir, "_locales", "en", "messages.json"), JSON.stringify({ extName: { message: "uBlock" } }));
    expect(resolveChromeMessage(extDir, "__MSG_extName__", "en")).toBe("uBlock");
  });

  it("builds Electron CookiesSetDetails with __Host- hostOnly and expiration handling", () => {
    const exp = unixMsToChromeMicros(Date.UTC(2030, 0, 1));
    const hostCookie = buildElectronCookieDetails(
      {
        host_key: ".example.com",
        name: "__Host-sid",
        value: "",
        encrypted_hex: "",
        path: "/",
        expires_utc: exp,
        is_secure: 1,
        is_httponly: 1,
        has_expires: 1,
        samesite: 2,
      },
      "abc",
    );
    expect(hostCookie).toEqual({
      url: "https://example.com/",
      name: "__Host-sid",
      value: "abc",
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "strict",
      expirationDate: chromeTimeToUnixSeconds(exp),
    });
    expect(hostCookie?.domain).toBeUndefined();
  });
});

function createFakeBrowserSession(extId: string) {
  const setCookies: CookiesSetDetails[] = [];
  const loadedExtDirs: string[] = [];
  let flushed = false;
  const session = {
    cookies: {
      get: () => Promise.resolve([{ domain: "linear.app", path: "/", name: "__Host-sid" }]),
      set: (d: CookiesSetDetails) => {
        setCookies.push(d);
        return Promise.resolve();
      },
      flushStore: () => {
        flushed = true;
        return Promise.resolve();
      },
    },
    extensions: {
      getAllExtensions: () => [],
      getExtension: () => null,
      removeExtension: () => undefined,
      loadExtension: (dir: string) => {
        loadedExtDirs.push(dir);
        return Promise.resolve({ id: extId });
      },
    },
  } as unknown as Session;
  return { session, setCookies, loadedExtDirs, isFlushed: () => flushed };
}

describe("previewChromeProfile & runChromeImport", () => {
  it("discovers profiles and scans cookies, localized extensions, bookmarks, history, and permissions", () => {
    const chromeRoot = makeDir("chrome-root-");
    createFakeChromeProfile(chromeRoot, "my-keychain-secret");

    expect(discoverChromeProfiles(chromeRoot).map((p) => `${p.id}:${p.name}`)).toEqual(["Profile 1:Work"]);

    const preview = previewChromeProfile("Profile 1", new Set(), chromeRoot, TEST_NOW_MS);
    expect(preview).not.toBeNull();
    expect(preview!.cookies.map((c) => c.domain).sort()).toEqual(["github.com", "linear.app"]);
    expect(preview!.extensions[0]!.name).toBe("Bitwarden Password Manager");
    expect(preview!.extensions[0]!.hasStorage).toBe(true);
    expect(preview!.totalBookmarks).toBe(2);
    expect(preview!.history.totalUrls).toBe(1);
    expect(preview!.permissions).toHaveLength(2);
  });

  it("selectively imports cookies, extensions, storage, bookmarks, history, and permissions", async () => {
    const chromeRoot = makeDir("chrome-root-");
    const userDataDir = makeDir("context-userdata-");
    const extId = createFakeChromeProfile(chromeRoot, "my-keychain-secret");
    const preview = previewChromeProfile("Profile 1", new Set(), chromeRoot, TEST_NOW_MS)!;
    const fake = createFakeBrowserSession(extId);
    const permissions = new BrowserPermissionStore(userDataDir);
    const history = new BrowserHistoryStore(userDataDir);
    const importedBookmarks: string[] = [];
    let extChanged = false;

    const report = await runChromeImport(
      {
        profileId: "Profile 1",
        cookies: { enabled: true, domains: ["github.com", "linear.app"], conflict: "skip" },
        extensions: { enabled: true, ids: [extId], copyStorage: true },
        bookmarks: { enabled: true, urls: ["https://github.com"], mode: "pin" },
        history: { enabled: true, days: 30, maxEntries: 100 },
        permissions: { enabled: true, items: preview.permissions, overwrite: false },
      },
      {
        userDataDir,
        browserSession: fake.session,
        permissions,
        history,
        importBookmarkTabs: (items) => {
          importedBookmarks.push(...items.map((i) => i.url));
          return { imported: items.length, skipped: 0 };
        },
        onExtensionsChanged: () => {
          extChanged = true;
        },
        chromeRoot,
        readKeychainPassword: () => "my-keychain-secret",
        nowMs: TEST_NOW_MS,
      },
    );

    expect(report.ok).toBe(true);
    expect(report.cookies).toEqual({ imported: 1, skipped: 1, failed: 0 });
    expect(fake.isFlushed()).toBe(true);
    expect(fake.setCookies[0]!.value).toBe("gh_secret_token");
    expect(report.extensions).toEqual({ imported: 1, skipped: 0, failed: 0, storageCopied: 1, errors: [] });
    expect(extChanged).toBe(true);
    expect(fake.loadedExtDirs[0]).toContain(join("browser-extensions", extId, "2026.1.0_0"));
    expect(existsSync(join(fake.loadedExtDirs[0]!, "manifest.json"))).toBe(true);
    expect(
      readFileSync(join(userDataDir, "Partitions", "browser", "Local Extension Settings", extId, "000003.log"), "utf8"),
    ).toBe("vault-prefs");
    expect(existsSync(join(userDataDir, "Partitions", "browser", "Local Extension Settings", extId, "LOCK"))).toBe(
      false,
    );
    expect(
      readFileSync(
        join(
          userDataDir,
          "Partitions",
          "browser",
          "IndexedDB",
          `chrome-extension_${extId}_0.indexeddb.leveldb`,
          "000005.log",
        ),
        "utf8",
      ),
    ).toBe("userstyle-data");
    expect(importedBookmarks).toEqual(["https://github.com"]);
    expect(report.history.imported).toBe(1);
    expect(history.search("pull requests")[0]!.url).toBe("https://github.com/pulls");
    expect(permissions.getDecision("https://linear.app", "notifications")).toBe("allow");
    expect(permissions.getDecision("https://meet.google.com", "media")).toBe("block");
  });
});
