// Chrome SQLite snapshot querying and macOS Chrome Safe Storage cookie decryption.
import { execFileSync } from "node:child_process";
import { createDecipheriv, createHash, pbkdf2Sync } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";

const CHROME_EPOCH_OFFSET_SEC = 11_644_473_600;
const MAC_PBKDF2_SALT = "saltysalt";
const MAC_PBKDF2_ITERATIONS = 1003;
const AES_KEY_LEN = 16;
const AES_IV = Buffer.alloc(16, 0x20);
const V24_HASH_LEN = 32;
const SQLITE_MAX_BUFFER = 64 * 1024 * 1024;

export function defaultChromeUserDataDir(platform: NodeJS.Platform = process.platform, home = homedir()): string {
  if (platform === "darwin") return join(home, "Library", "Application Support", "Google", "Chrome");
  return join(home, ".config", "google-chrome");
}

/** Copy a Chrome SQLite file (plus WAL/SHM if present) into an isolated temp directory before reading. */
export function withSqliteSnapshot<T>(srcDbPath: string, fn: (snapshotPath: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "ctx-chrome-"));
  const dst = join(dir, basename(srcDbPath));
  try {
    copyFileSync(srcDbPath, dst);
    for (const suffix of ["-wal", "-shm"]) {
      const sidecar = `${srcDbPath}${suffix}`;
      if (existsSync(sidecar)) copyFileSync(sidecar, `${dst}${suffix}`);
    }
    return fn(dst);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function sqliteBinary(platform: NodeJS.Platform = process.platform): string {
  return platform === "darwin" ? "/usr/bin/sqlite3" : "sqlite3";
}

export function querySqliteJson<T>(dbPath: string, sql: string): T[] {
  const out = execFileSync(sqliteBinary(), ["-readonly", "-json", dbPath, sql], {
    encoding: "utf8",
    maxBuffer: SQLITE_MAX_BUFFER,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  if (!out) return [];
  const parsed: unknown = JSON.parse(out);
  return Array.isArray(parsed) ? (parsed as T[]) : [];
}

export function readChromeCookiesMetaVersion(dbPath: string): number {
  const rows = querySqliteJson<{ value?: string | number }>(
    dbPath,
    "SELECT value FROM meta WHERE key = 'version' LIMIT 1;",
  );
  const raw = rows[0]?.value;
  const num = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(num) ? num : 0;
}

/** Derive macOS Chrome's 16-byte AES-128-CBC key from the Keychain "Chrome Safe Storage" password. */
export function deriveMacChromeKey(password: string): Buffer {
  return pbkdf2Sync(password, MAC_PBKDF2_SALT, MAC_PBKDF2_ITERATIONS, AES_KEY_LEN, "sha1");
}

/** Read macOS Keychain "Chrome Safe Storage" password (triggers native macOS Keychain consent dialog). */
export function readChromeSafeStoragePassword(platform: NodeJS.Platform = process.platform): string {
  if (platform !== "darwin") {
    throw new Error("Automatic Chrome cookie decryption is currently supported on macOS only.");
  }
  const password = execFileSync("/usr/bin/security", ["find-generic-password", "-w", "-s", "Chrome Safe Storage"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).replace(/\r?\n$/, "");
  if (!password) throw new Error('Keychain returned an empty "Chrome Safe Storage" key.');
  return password;
}

/**
 * Decrypt a hex-encoded Chrome `cookies.encrypted_value` blob on macOS (`v10` AES-128-CBC).
 * Strips the 32-byte `SHA256(host_key)` prefix introduced in Chrome cookies DB schema v24 (Chrome 130+).
 */
export function decryptChromeCookieValue(
  encryptedHex: string,
  key: Buffer,
  hostKey: string,
  metaVersion: number,
): string | null {
  if (!encryptedHex) return "";
  const blob = Buffer.from(encryptedHex, "hex");
  if (blob.length < 4) return null;
  const prefix = blob.subarray(0, 3).toString("ascii");
  if (prefix !== "v10" && prefix !== "v11") return null;
  try {
    const decipher = createDecipheriv("aes-128-cbc", key, AES_IV);
    const decrypted = Buffer.concat([decipher.update(blob.subarray(3)), decipher.final()]);
    if (metaVersion >= 24) {
      if (decrypted.length < V24_HASH_LEN) return null;
      const expectedHash = createHash("sha256").update(hostKey, "utf8").digest();
      if (!decrypted.subarray(0, V24_HASH_LEN).equals(expectedHash)) return null;
      return decrypted.subarray(V24_HASH_LEN).toString("utf8");
    }
    return decrypted.toString("utf8");
  } catch {
    return null;
  }
}

export function chromeTimeToUnixSeconds(chromeMicros: number): number | undefined {
  if (!Number.isFinite(chromeMicros) || chromeMicros <= 0) return undefined;
  const unixSec = Math.floor(chromeMicros / 1_000_000) - CHROME_EPOCH_OFFSET_SEC;
  return unixSec > 0 ? unixSec : undefined;
}

export function chromeTimeToUnixMs(chromeMicros: number): number {
  const sec = chromeTimeToUnixSeconds(chromeMicros);
  return sec ? sec * 1000 : 0;
}

export function unixMsToChromeMicros(unixMs: number): number {
  return (Math.floor(unixMs / 1000) + CHROME_EPOCH_OFFSET_SEC) * 1_000_000;
}
