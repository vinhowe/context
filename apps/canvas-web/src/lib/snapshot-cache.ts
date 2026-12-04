/** IndexedDB persistent cache for `CANV1` (`postcard` + `lz4_flex`) binary board snapshots. */

const DB_NAME = "canvas-snapshots-v1";
const STORE_NAME = "snapshots";

function isCanv1Bytes(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 9 && bytes[0] === 0x43 && bytes[1] === 0x41 && bytes[2] === 0x4e && bytes[3] === 0x56;
}

function openSnapshotDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null): void => {
      if (settled) return;
      settled = true;
      resolve(db);
    };
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => db.close();
        finish(db);
      };
      req.onerror = () => finish(null);
      req.onblocked = () => finish(null);
    } catch {
      finish(null);
    }
  });
}

function decodeCachedValue(val: unknown): { bytes: Uint8Array | null; corrupt: boolean } {
  if (val === undefined || val === null) return { bytes: null, corrupt: false };
  const bytes = val instanceof Uint8Array ? val : val instanceof ArrayBuffer ? new Uint8Array(val) : null;
  if (bytes && isCanv1Bytes(bytes)) return { bytes, corrupt: false };
  return { bytes: null, corrupt: true };
}

/** Load a cached `CANV1` binary snapshot for `boardId`, or `null` if missing/corrupt. */
export async function loadCachedSnapshot(boardId: string): Promise<Uint8Array | null> {
  const db = await openSnapshotDb();
  if (!db) return null;
  const result = await new Promise<{ bytes: Uint8Array | null; corrupt: boolean }>((resolve) => {
    let settled = false;
    const finish = (out: { bytes: Uint8Array | null; corrupt: boolean }): void => {
      if (settled) return;
      settled = true;
      try {
        db.close();
      } catch {
        // Ignore close errors on already-closed connections.
      }
      resolve(out);
    };
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(boardId);
      req.onsuccess = () => finish(decodeCachedValue(req.result));
      req.onerror = () => finish({ bytes: null, corrupt: false });
      tx.onabort = () => finish({ bytes: null, corrupt: false });
      tx.onerror = () => finish({ bytes: null, corrupt: false });
    } catch {
      finish({ bytes: null, corrupt: false });
    }
  });
  if (result.corrupt) void deleteCachedSnapshot(boardId);
  return result.bytes;
}

function runWriteTransaction(db: IDBDatabase, op: (store: IDBObjectStore) => void): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      try {
        db.close();
      } catch {
        // Ignore close errors on already-closed connections.
      }
      resolve();
    };
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      op(tx.objectStore(STORE_NAME));
      tx.oncomplete = finish;
      tx.onerror = finish;
      tx.onabort = finish;
    } catch {
      finish();
    }
  });
}

/** Persist a `CANV1` binary snapshot for `boardId` in IndexedDB. */
export async function saveCachedSnapshot(boardId: string, bytes: Uint8Array): Promise<void> {
  if (!isCanv1Bytes(bytes)) return;
  const db = await openSnapshotDb();
  if (!db) return;
  await runWriteTransaction(db, (store) => {
    store.put(bytes, boardId);
  });
}

/** Delete any cached snapshot for a deleted board. */
export async function deleteCachedSnapshot(boardId: string): Promise<void> {
  const db = await openSnapshotDb();
  if (!db) return;
  await runWriteTransaction(db, (store) => {
    store.delete(boardId);
  });
}
