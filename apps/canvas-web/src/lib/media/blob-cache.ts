import { getCanvasHostConfig } from "../host-config.ts";

export type MediaMime = "image/png" | "image/jpeg" | "image/webp" | "application/pdf";

export const MAX_BLOB_BYTES = 25 * 1024 * 1024;

export type BlobBytesResult =
  { status: "loaded"; bytes: Uint8Array; mime: MediaMime } | { status: "missing" | "corrupt" };

export type ImageBitmapResult = { status: "loaded"; bitmap: ImageBitmap } | { status: "missing" | "corrupt" };

export interface BlobCacheOptions {
  fetchImpl?: typeof fetch | undefined;
  indexedDBImpl?: IDBFactory | null | undefined;
  createImageBitmapImpl?: ((blob: Blob) => Promise<ImageBitmap>) | undefined;
  baseUrl?: string | undefined;
  maxMemoryBytes?: number | undefined;
  maxMemoryEntries?: number | undefined;
}

interface MemoryEntry {
  bytes: Uint8Array;
  mime: MediaMime;
}

interface StoredBlobRecord {
  sha256: string;
  mime: MediaMime;
  bytes: Uint8Array;
  updatedAtMs: number;
}

const IDB_NAME = "canvas-blob-cache";
const IDB_VERSION = 1;
const IDB_STORE = "blobs";
const DEFAULT_MAX_MEMORY_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_MEMORY_ENTRIES = 32;

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_MAGIC = [0xff, 0xd8, 0xff];
const RIFF_MAGIC = [0x52, 0x49, 0x46, 0x46];
const WEBP_MAGIC = [0x57, 0x45, 0x42, 0x50];
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d];
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

function matchesBytesAt(bytes: Uint8Array, offset: number, expected: readonly number[]): boolean {
  if (bytes.byteLength < offset + expected.length) return false;
  for (let i = 0; i < expected.length; i++) {
    if (bytes[offset + i] !== expected[i]) return false;
  }
  return true;
}

/** Validate leading magic bytes matching `canvas-server/src/blobs.rs`. */
export function validateMediaMagic(bytes: Uint8Array): MediaMime | null {
  if (matchesBytesAt(bytes, 0, PNG_MAGIC)) return "image/png";
  if (matchesBytesAt(bytes, 0, JPEG_MAGIC)) return "image/jpeg";
  if (bytes.byteLength >= 12 && matchesBytesAt(bytes, 0, RIFF_MAGIC) && matchesBytesAt(bytes, 8, WEBP_MAGIC)) {
    return "image/webp";
  }
  if (matchesBytesAt(bytes, 0, PDF_MAGIC)) return "application/pdf";
  return null;
}

/** Compute lowercase 64-character hex SHA-256 digest of `bytes`. */
export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
  const view = new Uint8Array(digest);
  let hex = "";
  for (const byte of view) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

function isStoredBlobRecord(raw: unknown): raw is StoredBlobRecord {
  if (typeof raw !== "object" || raw === null) return false;
  const rec = raw as { sha256?: unknown; bytes?: unknown };
  return typeof rec.sha256 === "string" && rec.bytes instanceof Uint8Array;
}

function openBlobDatabase(idb: IDBFactory): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      const req = idb.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: "sha256" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function readIdbBlob(db: IDBDatabase, sha256: string): Promise<StoredBlobRecord | null> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(sha256);
      req.onsuccess = () => resolve(isStoredBlobRecord(req.result) ? req.result : null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function writeIdbBlob(db: IDBDatabase, record: StoredBlobRecord): Promise<void> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

function deleteIdbBlob(db: IDBDatabase, sha256: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).delete(sha256);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

function buildBlobUrl(baseUrl: string, sha256: string, boardId: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  return boardId
    ? `${cleanBase}/api/blobs/${sha256}?board=${encodeURIComponent(boardId)}`
    : `${cleanBase}/api/blobs/${sha256}`;
}

async function verifyBlobBytes(sha256: string, bytes: Uint8Array): Promise<MediaMime | null> {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_BLOB_BYTES) return null;
  const mime = validateMediaMagic(bytes);
  if (!mime) return null;
  return (await computeSha256Hex(bytes)) === sha256 ? mime : null;
}

function resolveBlobCacheConfig(options: BlobCacheOptions) {
  const defaultIdb = typeof globalThis.indexedDB !== "undefined" ? globalThis.indexedDB : null;
  const idb = options.indexedDBImpl === undefined ? defaultIdb : options.indexedDBImpl;
  const createBitmap =
    options.createImageBitmapImpl ??
    (typeof globalThis.createImageBitmap === "function" ? globalThis.createImageBitmap.bind(globalThis) : null);
  return {
    fetchImpl: options.fetchImpl ?? globalThis.fetch.bind(globalThis),
    idb,
    createBitmapImpl: createBitmap,
    baseUrl: options.baseUrl ?? getCanvasHostConfig().apiBaseUrl,
    maxMemBytes: Math.max(1, options.maxMemoryBytes ?? DEFAULT_MAX_MEMORY_BYTES),
    maxMemEntries: Math.max(1, options.maxMemoryEntries ?? DEFAULT_MAX_MEMORY_ENTRIES),
  };
}

/** Content-addressed `sha256` media blob cache backed by memory LRU + IndexedDB. */
export class BlobCache {
  private readonly fetchImpl: typeof fetch;
  private readonly createBitmapImpl: ((blob: Blob) => Promise<ImageBitmap>) | null;
  private readonly baseUrl: string;
  private readonly maxMemBytes: number;
  private readonly maxMemEntries: number;
  private readonly mem = new Map<string, MemoryEntry>();
  private readonly inflight = new Map<string, Promise<BlobBytesResult>>();
  private memBytes = 0;
  private dbPromise: Promise<IDBDatabase | null> | null;
  private openedDb: IDBDatabase | null = null;
  private disposed = false;

  constructor(options: BlobCacheOptions = {}) {
    const cfg = resolveBlobCacheConfig(options);
    this.fetchImpl = cfg.fetchImpl;
    this.dbPromise = cfg.idb ? this.initDb(cfg.idb) : null;
    this.createBitmapImpl = cfg.createBitmapImpl;
    this.baseUrl = cfg.baseUrl;
    this.maxMemBytes = cfg.maxMemBytes;
    this.maxMemEntries = cfg.maxMemEntries;
  }

  /** Seed a validated local upload into memory and IndexedDB before server round-trip. */
  async putLocal(sha256: string, _mime: string, bytes: Uint8Array): Promise<void> {
    if (this.isDisposed() || !SHA256_HEX_RE.test(sha256)) return;
    const detected = await verifyBlobBytes(sha256, bytes);
    if (!detected || this.isDisposed()) return;
    const copy = new Uint8Array(bytes);
    this.setMemory(sha256, { bytes: copy, mime: detected });
    const db = await this.getDb();
    if (db && !this.isDisposed()) {
      await writeIdbBlob(db, { sha256, mime: detected, bytes: copy, updatedAtMs: Date.now() });
    }
  }

  /** Fetch verified blob bytes from memory, IndexedDB, or `/api/blobs/:hash` (with `?board=` for guests). */
  async getBlobBytes(sha256: string, boardId?: string): Promise<BlobBytesResult> {
    if (this.disposed || !SHA256_HEX_RE.test(sha256)) return { status: "missing" };
    const memHit = this.touchMemory(sha256);
    if (memHit) return { status: "loaded", bytes: memHit.bytes, mime: memHit.mime };

    const idbHit = await this.readVerifiedIdb(sha256);
    if (this.isDisposed()) return { status: "missing" };
    if (idbHit) return { status: "loaded", bytes: idbHit.bytes, mime: idbHit.mime };

    const cleanBoard = boardId?.trim() ?? "";
    const inflightKey = `${sha256}\0${cleanBoard}`;
    const existing = this.inflight.get(inflightKey);
    if (existing) return existing;

    const task = this.fetchAndCache(sha256, cleanBoard).finally(() => {
      this.inflight.delete(inflightKey);
    });
    this.inflight.set(inflightKey, task);
    return task;
  }

  /** Decode a raster image blob into an `ImageBitmap` (`"corrupt"` on decode failure or PDF bytes). */
  async getImageBitmap(sha256: string, boardId?: string): Promise<ImageBitmapResult> {
    const res = await this.getBlobBytes(sha256, boardId);
    if (res.status !== "loaded") return { status: res.status };
    if (res.mime === "application/pdf" || !this.createBitmapImpl) return { status: "corrupt" };
    try {
      const bitmap = await this.createBitmapImpl(new Blob([new Uint8Array(res.bytes)], { type: res.mime }));
      if (this.disposed) {
        bitmap.close();
        return { status: "missing" };
      }
      return { status: "loaded", bitmap };
    } catch {
      return { status: "corrupt" };
    }
  }

  dispose(): void {
    this.disposed = true;
    this.mem.clear();
    this.memBytes = 0;
    this.inflight.clear();
    this.openedDb?.close();
    this.openedDb = null;
    this.dbPromise = null;
  }

  private async initDb(idb: IDBFactory): Promise<IDBDatabase | null> {
    const db = await openBlobDatabase(idb);
    if (this.disposed) {
      db?.close();
      return null;
    }
    this.openedDb = db;
    return db;
  }

  private async getDb(): Promise<IDBDatabase | null> {
    return this.dbPromise ? await this.dbPromise : null;
  }

  private async readVerifiedIdb(sha256: string): Promise<MemoryEntry | null> {
    const db = await this.getDb();
    if (!db || this.isDisposed()) return null;
    const record = await readIdbBlob(db, sha256);
    if (!record || this.isDisposed()) return null;
    const verified = await verifyBlobBytes(sha256, record.bytes);
    if (this.isDisposed()) return null;
    if (!verified) {
      await deleteIdbBlob(db, sha256);
      return null;
    }
    const entry: MemoryEntry = { bytes: record.bytes, mime: verified };
    this.setMemory(sha256, entry);
    return entry;
  }

  private async fetchAndCache(sha256: string, cleanBoard: string): Promise<BlobBytesResult> {
    let bytes: Uint8Array;
    try {
      const res = await this.fetchImpl(buildBlobUrl(this.baseUrl, sha256, cleanBoard), {
        cache: cleanBoard ? "no-store" : "default",
      });
      if (!res.ok) return { status: "missing" };
      bytes = new Uint8Array(await res.arrayBuffer());
    } catch {
      return { status: "missing" };
    }
    const mime = await verifyBlobBytes(sha256, bytes);
    if (!mime) return { status: "corrupt" };
    if (!this.isDisposed()) {
      this.setMemory(sha256, { bytes, mime });
      const db = await this.getDb();
      if (db && !this.isDisposed()) {
        await writeIdbBlob(db, { sha256, mime, bytes, updatedAtMs: Date.now() });
      }
    }
    return { status: "loaded", bytes, mime };
  }

  private isDisposed(): boolean {
    return this.disposed;
  }

  private touchMemory(sha256: string): MemoryEntry | null {
    const entry = this.mem.get(sha256);
    if (!entry) return null;
    this.mem.delete(sha256);
    this.mem.set(sha256, entry);
    return entry;
  }

  private setMemory(sha256: string, entry: MemoryEntry): void {
    const prev = this.mem.get(sha256);
    if (prev) {
      this.memBytes -= prev.bytes.byteLength;
      this.mem.delete(sha256);
    }
    if (entry.bytes.byteLength > this.maxMemBytes) return;
    this.mem.set(sha256, entry);
    this.memBytes += entry.bytes.byteLength;
    for (const [oldestKey, oldest] of this.mem) {
      if (this.memBytes <= this.maxMemBytes && this.mem.size <= this.maxMemEntries) break;
      this.mem.delete(oldestKey);
      this.memBytes -= oldest.bytes.byteLength;
    }
  }
}
