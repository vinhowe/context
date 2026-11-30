/** IndexedDB persistent cache for `CANV1` (`postcard` + `lz4_flex`) binary board snapshots. */

const DB_NAME = "canvas-snapshots-v1";
const STORE_NAME = "snapshots";

function isCanv1Bytes(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 9 && bytes[0] === 0x43 && bytes[1] === 0x41 && bytes[2] === 0x4e && bytes[3] === 0x56;
}

function openSnapshotDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** Load a cached `CANV1` binary snapshot for `boardId`, or `null` if missing/corrupt. */
export async function loadCachedSnapshot(boardId: string): Promise<Uint8Array | null> {
  const db = await openSnapshotDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(boardId);
      req.onsuccess = () => {
        const val: unknown = req.result;
        const bytes = val instanceof Uint8Array ? val : val instanceof ArrayBuffer ? new Uint8Array(val) : null;
        resolve(bytes && isCanv1Bytes(bytes) ? bytes : null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    } finally {
      db.close();
    }
  });
}

/** Persist a `CANV1` binary snapshot for `boardId` in IndexedDB. */
export async function saveCachedSnapshot(boardId: string, bytes: Uint8Array): Promise<void> {
  if (!isCanv1Bytes(bytes)) return;
  const db = await openSnapshotDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(bytes, boardId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    } finally {
      db.close();
    }
  });
}

/** Delete any cached snapshot for a deleted board. */
export async function deleteCachedSnapshot(boardId: string): Promise<void> {
  const db = await openSnapshotDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(boardId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    } finally {
      db.close();
    }
  });
}
