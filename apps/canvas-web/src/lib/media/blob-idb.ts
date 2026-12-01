export interface StoredBlobRecord {
  sha256: string;
  mime: string;
  bytes: Uint8Array;
  updatedAtMs: number;
}

const IDB_NAME = "canvas-blob-cache";
const IDB_VERSION = 1;
const IDB_STORE = "blobs";

function isStoredBlobRecord(raw: unknown): raw is StoredBlobRecord {
  if (typeof raw !== "object" || raw === null) return false;
  const rec = raw as { sha256?: unknown; bytes?: unknown };
  return typeof rec.sha256 === "string" && rec.bytes instanceof Uint8Array;
}

export function openBlobDatabase(idb: IDBFactory): Promise<IDBDatabase | null> {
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

export function readIdbBlob(db: IDBDatabase, sha256: string): Promise<StoredBlobRecord | null> {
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

export function writeIdbBlob(db: IDBDatabase, record: StoredBlobRecord): Promise<void> {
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

export function deleteIdbBlob(db: IDBDatabase, sha256: string): Promise<void> {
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
