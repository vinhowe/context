import { getCanvasHostConfig } from "../host-config.ts";
import { idbRead, idbWrite, openIdbDatabase } from "../idb-store.ts";
import { requireCanvasClientDelegates } from "../wasm/client-delegates.ts";
import { decodeBlobImageSource, type GpuImageSource } from "./hdr-image.ts";

const BLOB_IDB_OPTS = { name: "canvas-blob-cache", version: 1, storeName: "blobs", keyPath: "sha256" } as const;

interface StoredBlobRecord {
  sha256: string;
  mime: string;
  bytes: Uint8Array;
  updatedAtMs: number;
}

function decodeStoredBlob(raw: unknown): StoredBlobRecord | null {
  if (typeof raw !== "object" || raw === null) return null;
  const rec = raw as { sha256?: unknown; bytes?: unknown };
  return typeof rec.sha256 === "string" && rec.bytes instanceof Uint8Array ? (raw as StoredBlobRecord) : null;
}

export type MediaMime = "image/png" | "image/jpeg" | "image/webp" | "image/avif" | "application/pdf";

export const MAX_BLOB_BYTES = 25 * 1024 * 1024;

export type BlobBytesResult =
  { status: "loaded"; bytes: Uint8Array; mime: MediaMime } | { status: "missing" | "corrupt" };

export type ImageBitmapResult = { status: "loaded"; bitmap: ImageBitmap } | { status: "missing" | "corrupt" };

export type ImageSourceResult =
  { status: "loaded"; source: GpuImageSource; isHdrOrWide: boolean } | { status: "missing" | "corrupt" };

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

const DEFAULT_MAX_MEMORY_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_MEMORY_ENTRIES = 256;

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

/** Validate leading magic bytes via canonical Rust `canvas-client::detect_media_mime`. */
export function validateMediaMagic(bytes: Uint8Array): MediaMime | null {
  const header = bytes.byteLength > 64 ? bytes.subarray(0, 64) : bytes;
  const mime = requireCanvasClientDelegates().detectMediaMime(header);
  return (mime as MediaMime | undefined) ?? null;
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
    hasCustomBitmapImpl: Boolean(options.createImageBitmapImpl),
    baseUrl: options.baseUrl ?? getCanvasHostConfig().apiBaseUrl,
    maxMemBytes: Math.max(1, options.maxMemoryBytes ?? DEFAULT_MAX_MEMORY_BYTES),
    maxMemEntries: Math.max(1, options.maxMemoryEntries ?? DEFAULT_MAX_MEMORY_ENTRIES),
  };
}

/** Content-addressed `sha256` media blob cache backed by memory LRU + IndexedDB. */
export class BlobCache {
  private readonly fetchImpl: typeof fetch;
  private readonly createBitmapImpl: ((blob: Blob) => Promise<ImageBitmap>) | null;
  private readonly hasCustomBitmapImpl: boolean;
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
    this.hasCustomBitmapImpl = cfg.hasCustomBitmapImpl;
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
      await idbWrite(db, BLOB_IDB_OPTS.storeName, (s) =>
        s.put({ sha256, mime: detected, bytes: copy, updatedAtMs: Date.now() }),
      );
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

  /** Decode a raster image for GPU upload, preserving HDR gain maps, `cICP`, 16-bit depth, and wide gamut. */
  async getImageSource(
    sha256: string,
    boardId?: string,
    opts?: { preferHdrElement?: boolean | undefined },
  ): Promise<ImageSourceResult> {
    const res = await this.getBlobBytes(sha256, boardId);
    if (res.status !== "loaded") return { status: res.status };
    if (res.mime === "application/pdf") return { status: "corrupt" };
    const decoded = await decodeBlobImageSource({
      bytes: res.bytes,
      mime: res.mime,
      preferHdrElement: Boolean(opts?.preferHdrElement),
      hasCustomBitmapImpl: this.hasCustomBitmapImpl,
      createBitmapImpl: this.createBitmapImpl,
    });
    if (!decoded) return { status: "corrupt" };
    if (this.disposed) {
      decoded.source.release();
      return { status: "missing" };
    }
    return { status: "loaded", source: decoded.source, isHdrOrWide: decoded.isHdrOrWide };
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
    const db = await openIdbDatabase(idb, BLOB_IDB_OPTS);
    if (this.disposed) {
      db?.close();
      return null;
    }
    this.openedDb = db;
    return db;
  }

  private async getDb(): Promise<IDBDatabase | null> {
    return this.dbPromise ?? null;
  }

  private async readVerifiedIdb(sha256: string): Promise<MemoryEntry | null> {
    const db = await this.getDb();
    if (!db || this.isDisposed()) return null;
    const record = await idbRead(db, BLOB_IDB_OPTS.storeName, sha256, { decode: decodeStoredBlob, fallback: null });
    if (!record || this.isDisposed()) return null;
    const verified = await verifyBlobBytes(sha256, record.bytes);
    if (this.isDisposed()) return null;
    if (!verified) {
      await idbWrite(db, BLOB_IDB_OPTS.storeName, (s) => s.delete(sha256));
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
        await idbWrite(db, BLOB_IDB_OPTS.storeName, (s) => s.put({ sha256, mime, bytes, updatedAtMs: Date.now() }));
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
