/** Shared resilient IndexedDB open/read/write wrappers with single-settlement guards. */

export interface OpenIdbOptions {
  readonly name: string;
  readonly version?: number;
  readonly storeName: string;
  readonly keyPath?: string;
}

function safeClose(db: IDBDatabase): void {
  try {
    db.close();
  } catch {
    // Ignore close errors on already-closed connections.
  }
}

export function openIdbDatabase(idb: IDBFactory | null | undefined, opts: OpenIdbOptions): Promise<IDBDatabase | null> {
  if (!idb) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null): void => {
      if (settled) return;
      settled = true;
      resolve(db);
    };
    try {
      const req = idb.open(opts.name, opts.version ?? 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(opts.storeName)) {
          db.createObjectStore(opts.storeName, opts.keyPath ? { keyPath: opts.keyPath } : undefined);
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => safeClose(db);
        finish(db);
      };
      req.onerror = () => finish(null);
      req.onblocked = () => finish(null);
    } catch {
      finish(null);
    }
  });
}

export function idbRead<T>(
  db: IDBDatabase,
  storeName: string,
  key: IDBValidKey,
  opts: { readonly decode: (raw: unknown) => T; readonly fallback: T; readonly closeAfter?: boolean },
): Promise<T> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (out: T): void => {
      if (settled) return;
      settled = true;
      if (opts.closeAfter) safeClose(db);
      resolve(out);
    };
    try {
      const tx = db.transaction(storeName, "readonly");
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => finish(opts.decode(req.result));
      req.onerror = () => finish(opts.fallback);
      tx.onabort = () => finish(opts.fallback);
      tx.onerror = () => finish(opts.fallback);
    } catch {
      finish(opts.fallback);
    }
  });
}

export function idbWrite(
  db: IDBDatabase,
  storeName: string,
  op: (store: IDBObjectStore) => void,
  closeAfter = false,
): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      if (closeAfter) safeClose(db);
      resolve();
    };
    try {
      const tx = db.transaction(storeName, "readwrite");
      op(tx.objectStore(storeName));
      tx.oncomplete = finish;
      tx.onerror = finish;
      tx.onabort = finish;
    } catch {
      finish();
    }
  });
}
