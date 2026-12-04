import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { loadCachedSnapshot, saveCachedSnapshot } from "./snapshot-cache.ts";

const g = globalThis as Record<string, unknown>;
const prevIndexedDb = g.indexedDB;

afterEach(() => {
  g.indexedDB = prevIndexedDb;
});

interface FakeTx {
  objectStore: () => {
    get: (key: string) => { onsuccess?: () => void; onerror?: () => void; result?: unknown };
    put: (val: unknown, key: string) => void;
    delete: (key: string) => void;
  };
  oncomplete?: () => void;
  onerror?: () => void;
  onabort?: () => void;
}

void describe("snapshot-cache IndexedDB resilience", () => {
  void it("resolves null when indexedDB.open is blocked instead of hanging", async () => {
    g.indexedDB = {
      open: () => {
        const req: { onblocked?: () => void } = {};
        queueMicrotask(() => req.onblocked?.());
        return req;
      },
    };
    assert.equal(await loadCachedSnapshot("brd_blocked"), null);
  });

  void it("resolves null on transaction abort and closes the db connection", async () => {
    let closed = 0;
    g.indexedDB = {
      open: () => {
        const req: { result?: unknown; onsuccess?: () => void } = {};
        queueMicrotask(() => {
          req.result = {
            close: () => {
              closed += 1;
            },
            transaction: (): FakeTx => {
              const tx: FakeTx = {
                objectStore: () => ({
                  get: () => ({}),
                  put: () => undefined,
                  delete: () => undefined,
                }),
              };
              queueMicrotask(() => tx.onabort?.());
              return tx;
            },
          };
          req.onsuccess?.();
        });
        return req;
      },
    };
    assert.equal(await loadCachedSnapshot("brd_abort"), null);
    assert.equal(closed, 1);
  });

  void it("evicts corrupt non-CANV1 values stored in IndexedDB and preserves valid snapshots", async () => {
    const store = new Map<string, unknown>([["brd_bad", new Uint8Array([1, 2, 3, 4])]]);
    const deleted: string[] = [];

    g.indexedDB = {
      open: () => {
        const req: { result?: unknown; onsuccess?: () => void } = {};
        queueMicrotask(() => {
          req.result = {
            close: () => undefined,
            transaction: (): FakeTx => {
              const tx: FakeTx = {
                objectStore: () => ({
                  get: (key: string) => {
                    const getReq: { onsuccess?: () => void; result?: unknown } = {};
                    queueMicrotask(() => {
                      getReq.result = store.get(key);
                      getReq.onsuccess?.();
                    });
                    return getReq;
                  },
                  put: (val: unknown, key: string) => {
                    store.set(key, val);
                    queueMicrotask(() => tx.oncomplete?.());
                  },
                  delete: (key: string) => {
                    deleted.push(key);
                    store.delete(key);
                    queueMicrotask(() => tx.oncomplete?.());
                  },
                }),
              };
              return tx;
            },
          };
          req.onsuccess?.();
        });
        return req;
      },
    };

    assert.equal(await loadCachedSnapshot("brd_bad"), null);
    for (let i = 0; i < 6; i++) await Promise.resolve();
    assert.deepEqual(deleted, ["brd_bad"]);
    assert.equal(store.has("brd_bad"), false);

    const valid = new Uint8Array([0x43, 0x41, 0x4e, 0x56, 1, 0, 0, 0, 0]);
    await saveCachedSnapshot("brd_ok", valid);
    assert.deepEqual(await loadCachedSnapshot("brd_ok"), valid);
  });
});
