import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BlobCache, computeSha256Hex, MAX_BLOB_BYTES, validateMediaMagic } from "./blob-cache.ts";

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const WEBP_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1]);
const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);

interface FakeIdbHarness {
  factory: IDBFactory;
  records: Map<string, unknown>;
  deletedKeys: string[];
}

function makeFakeRequest<T>(run: () => T): IDBRequest<T> {
  const req = {
    result: undefined as unknown as T,
    onsuccess: null as ((ev: Event) => void) | null,
    onerror: null as ((ev: Event) => void) | null,
  };
  queueMicrotask(() => {
    try {
      req.result = run();
      req.onsuccess?.({} as Event);
    } catch {
      req.onerror?.({} as Event);
    }
  });
  return req as unknown as IDBRequest<T>;
}

function makeFakeIdb(seed?: Map<string, unknown>): FakeIdbHarness {
  const records = seed ?? new Map<string, unknown>();
  const deletedKeys: string[] = [];
  const store = {
    get: (key: string) => makeFakeRequest(() => records.get(key)),
    put: (val: { sha256: string }) => {
      records.set(val.sha256, val);
    },
    delete: (key: string) => {
      deletedKeys.push(key);
      records.delete(key);
    },
  };
  const db = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => store,
    transaction: () => {
      const tx = {
        objectStore: () => store,
        oncomplete: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onabort: null as (() => void) | null,
      };
      queueMicrotask(() => tx.oncomplete?.());
      return tx;
    },
    close: () => undefined,
  };
  const factory = {
    open: () => {
      const req = {
        result: db,
        onupgradeneeded: null as (() => void) | null,
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onblocked: null as (() => void) | null,
      };
      queueMicrotask(() => {
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;
  return { factory, records, deletedKeys };
}

function makeResponse(status: number, bytes?: Uint8Array): Response {
  const body = bytes ? new Uint8Array(bytes) : new Uint8Array(0);
  return new Response(body, { status });
}

void describe("validateMediaMagic & computeSha256Hex", () => {
  void it("accepts PNG, JPEG, WebP, and PDF headers and rejects unsafe or truncated payloads", () => {
    assert.equal(validateMediaMagic(PNG_BYTES), "image/png");
    assert.equal(validateMediaMagic(JPEG_BYTES), "image/jpeg");
    assert.equal(validateMediaMagic(WEBP_BYTES), "image/webp");
    assert.equal(validateMediaMagic(PDF_BYTES), "application/pdf");

    assert.equal(validateMediaMagic(new Uint8Array(0)), null);
    assert.equal(validateMediaMagic(new Uint8Array([0x89, 0x50, 0x4e])), null);
    assert.equal(validateMediaMagic(new TextEncoder().encode("<svg></svg>")), null);
    assert.equal(validateMediaMagic(new TextEncoder().encode("RIFF0000WAVE")), null);
    assert.equal(validateMediaMagic(new TextEncoder().encode("hello")), null);
  });

  void it("computes deterministic lowercase 64-hex SHA-256 digests", async () => {
    const emptyHex = await computeSha256Hex(new Uint8Array(0));
    assert.equal(emptyHex, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    const pngHex = await computeSha256Hex(PNG_BYTES);
    assert.match(pngHex, /^[0-9a-f]{64}$/);
    assert.equal(pngHex, await computeSha256Hex(new Uint8Array(PNG_BYTES)));
  });
});

void describe("BlobCache", () => {
  void it("serves putLocal blobs offline without fetching and rejects invalid magic or oversized blobs", async () => {
    let fetchCalls = 0;
    const sha = await computeSha256Hex(PNG_BYTES);
    const cache = new BlobCache({
      indexedDBImpl: null,
      fetchImpl: () => {
        fetchCalls++;
        return Promise.resolve(makeResponse(404));
      },
    });
    await cache.putLocal(sha, "image/png", PNG_BYTES);
    await cache.putLocal("0".repeat(64), "image/png", new TextEncoder().encode("not-png"));
    await cache.putLocal("1".repeat(64), "image/png", new Uint8Array(MAX_BLOB_BYTES + 1));

    const hit = await cache.getBlobBytes(sha);
    assert.equal(hit.status, "loaded");
    assert.equal(hit.mime, "image/png");
    assert.deepEqual(hit.bytes, PNG_BYTES);
    const invalid = await cache.getBlobBytes("0".repeat(64));
    assert.equal(invalid.status, "missing");
    assert.equal(fetchCalls, 1);
    cache.dispose();
  });

  void it("uses owner vs guest ?board= URLs and deduplicates concurrent in-flight fetches", async () => {
    const sha = await computeSha256Hex(JPEG_BYTES);
    const seen: { url: string; cache: string | undefined }[] = [];
    let releaseFetch!: () => void;
    const fetchGate = new Promise<void>((r) => {
      releaseFetch = r;
    });
    const cache = new BlobCache({
      indexedDBImpl: null,
      baseUrl: "https://canvas.test",
      fetchImpl: async (input, init) => {
        seen.push({ url: typeof input === "string" ? input : "", cache: init?.cache });
        await fetchGate;
        return makeResponse(200, JPEG_BYTES);
      },
    });

    const pending = Promise.all([
      cache.getBlobBytes(sha, "board/1"),
      cache.getBlobBytes(sha, "board/1"),
      cache.getBlobBytes(sha, "board/1"),
    ]);
    releaseFetch();
    const [a, b, c] = await pending;
    assert.equal(a.status, "loaded");
    assert.equal(b.status, "loaded");
    assert.equal(c.status, "loaded");
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.url, `https://canvas.test/api/blobs/${sha}?board=board%2F1`);
    assert.equal(seen[0]!.cache, "no-store");

    const ownerSha = await computeSha256Hex(WEBP_BYTES);
    const ownerCache = new BlobCache({
      indexedDBImpl: null,
      fetchImpl: (input, init) => {
        seen.push({ url: typeof input === "string" ? input : "", cache: init?.cache });
        return Promise.resolve(makeResponse(200, WEBP_BYTES));
      },
    });
    const ownerRes = await ownerCache.getBlobBytes(ownerSha);
    assert.equal(ownerRes.status, "loaded");
    assert.equal(seen[1]!.url, `/api/blobs/${ownerSha}`);
    assert.equal(seen[1]!.cache, "default");
  });

  void it("reads from IndexedDB, purges corrupt IDB records, and falls back when IDB throws", async () => {
    const sha = await computeSha256Hex(PNG_BYTES);
    const idb = makeFakeIdb();
    const writer = new BlobCache({
      indexedDBImpl: idb.factory,
      fetchImpl: () => Promise.resolve(makeResponse(200, PNG_BYTES)),
    });
    assert.equal((await writer.getBlobBytes(sha)).status, "loaded");

    let readerFetchCalls = 0;
    const reader = new BlobCache({
      indexedDBImpl: idb.factory,
      fetchImpl: () => {
        readerFetchCalls++;
        return Promise.resolve(makeResponse(404));
      },
    });
    const persisted = await reader.getBlobBytes(sha);
    assert.equal(persisted.status, "loaded");
    assert.equal(readerFetchCalls, 0);

    idb.records.set(sha, { sha256: sha, mime: "image/png", bytes: new Uint8Array([1, 2, 3]), updatedAtMs: 0 });
    const repaired = new BlobCache({
      indexedDBImpl: idb.factory,
      fetchImpl: () => Promise.resolve(makeResponse(200, PNG_BYTES)),
    });
    assert.equal((await repaired.getBlobBytes(sha)).status, "loaded");
    assert.deepEqual(idb.deletedKeys, [sha]);

    const brokenIdb = {
      open: () => {
        throw new Error("IDB blocked");
      },
    } as unknown as IDBFactory;
    const fallback = new BlobCache({
      indexedDBImpl: brokenIdb,
      fetchImpl: () => Promise.resolve(makeResponse(200, PNG_BYTES)),
    });
    assert.equal((await fallback.getBlobBytes(sha)).status, "loaded");
  });

  void it("isolates missing/corrupt responses and decodes ImageBitmaps safely", async () => {
    const pngSha = await computeSha256Hex(PNG_BYTES);
    const pdfSha = await computeSha256Hex(PDF_BYTES);
    const fakeBitmap = { width: 10, height: 10, close: () => undefined } as unknown as ImageBitmap;

    const cache = new BlobCache({
      indexedDBImpl: null,
      createImageBitmapImpl: () => Promise.resolve(fakeBitmap),
      fetchImpl: (input) => {
        const url = typeof input === "string" ? input : "";
        if (url.includes(pngSha)) return Promise.resolve(makeResponse(200, PNG_BYTES));
        if (url.includes(pdfSha)) return Promise.resolve(makeResponse(200, PDF_BYTES));
        if (url.includes("a".repeat(64))) return Promise.resolve(makeResponse(403));
        return Promise.resolve(makeResponse(200, JPEG_BYTES));
      },
    });

    assert.equal((await cache.getBlobBytes("bad-hash")).status, "missing");
    assert.equal((await cache.getBlobBytes("a".repeat(64))).status, "missing");
    assert.equal((await cache.getBlobBytes("b".repeat(64))).status, "corrupt");

    const okBmp = await cache.getImageBitmap(pngSha);
    assert.equal(okBmp.status, "loaded");
    const pdfBmp = await cache.getImageBitmap(pdfSha);
    assert.equal(pdfBmp.status, "corrupt");

    const failingDecodeCache = new BlobCache({
      indexedDBImpl: null,
      fetchImpl: () => Promise.resolve(makeResponse(200, PNG_BYTES)),
      createImageBitmapImpl: () => Promise.reject(new Error("decode failed")),
    });
    assert.equal((await failingDecodeCache.getImageBitmap(pngSha)).status, "corrupt");
  });

  void it("does not fetch after dispose() mid-IDB read and rejects mismatched putLocal sha256", async () => {
    const pngSha = await computeSha256Hex(PNG_BYTES);
    const wrongSha = "f".repeat(64);
    const idb = makeFakeIdb();
    let fetchCalls = 0;

    const writer = new BlobCache({
      indexedDBImpl: idb.factory,
      fetchImpl: () => {
        fetchCalls++;
        return Promise.resolve(makeResponse(404));
      },
    });
    await writer.putLocal(wrongSha, "image/png", PNG_BYTES);
    assert.equal(idb.records.has(wrongSha), false);
    assert.equal((await writer.getBlobBytes(wrongSha)).status, "missing");
    assert.equal(fetchCalls, 1);
    writer.dispose();

    let resolveGet!: (val: unknown) => void;
    let notifyGetStarted!: () => void;
    const getStarted = new Promise<void>((r) => {
      notifyGetStarted = r;
    });
    const delayedFactory = {
      open: () => {
        const req = {
          result: {
            objectStoreNames: { contains: () => true },
            transaction: () => ({
              objectStore: () => ({
                get: () => {
                  const getReq = {
                    result: undefined as unknown,
                    onsuccess: null as (() => void) | null,
                    onerror: null as (() => void) | null,
                  };
                  resolveGet = (val) => {
                    getReq.result = val;
                    getReq.onsuccess?.();
                  };
                  notifyGetStarted();
                  return getReq;
                },
              }),
            }),
            close: () => undefined,
          },
          onupgradeneeded: null as (() => void) | null,
          onsuccess: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onblocked: null as (() => void) | null,
        };
        queueMicrotask(() => req.onsuccess?.());
        return req as unknown as IDBOpenDBRequest;
      },
    } as unknown as IDBFactory;

    let disposedFetchCalls = 0;
    const cache = new BlobCache({
      indexedDBImpl: delayedFactory,
      fetchImpl: () => {
        disposedFetchCalls++;
        return Promise.resolve(makeResponse(200, PNG_BYTES));
      },
    });
    const pending = cache.getBlobBytes(pngSha);
    await getStarted;
    cache.dispose();
    resolveGet(undefined);
    const res = await pending;
    assert.equal(res.status, "missing");
    assert.equal(disposedFetchCalls, 0);
  });
});
