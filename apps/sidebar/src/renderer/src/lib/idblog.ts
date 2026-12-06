// IndexedDB persistence for the sidebar's append-only event log (one DB per store name: "prod" or
// "test"). Confirmed hub events live in the `confirmed` store keyed by hub `seq`; sync cursor, hub
// log id, and unconfirmed local `pending` events live atomically in `meta`.
import type { Ev } from "$shared/events";
import type { HubFact } from "$shared/hubsaid";
import type { LogStorage, StoredLog, SyncMeta } from "$shared/synclog";

const DB_VERSION = 1;
const CONFIRMED = "confirmed";
const META = "meta";
const STATE_KEY = "state";

interface ConfirmedRow {
  seq: number;
  ev: HubFact;
}

interface MetaRow {
  key: string;
  seq: number;
  hubId: string | null;
  pending: Ev[];
}

function reqPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

function openDb(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(`sidebar-log-${name}`, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(CONFIRMED)) db.createObjectStore(CONFIRMED, { keyPath: "seq" });
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: "key" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB open failed"));
  });
}

/** Persistent IndexedDB `LogStorage` for the renderer's store. */
export function idbStorage(storeName: string): LogStorage {
  let opening: Promise<IDBDatabase> | null = null;
  const db = () => (opening ??= openDb(storeName));

  return {
    async load(): Promise<StoredLog> {
      const conn = await db();
      const tx = conn.transaction([CONFIRMED, META], "readonly");
      const [rows, meta] = await Promise.all([
        reqPromise(tx.objectStore(CONFIRMED).getAll() as IDBRequest<ConfirmedRow[]>),
        reqPromise(tx.objectStore(META).get(STATE_KEY) as IDBRequest<MetaRow | undefined>),
      ]);
      return {
        seq: meta?.seq ?? 0,
        hubId: meta?.hubId ?? null,
        confirmed: rows.map((r) => r.ev),
        pending: meta?.pending ?? [],
      };
    },

    async saveConfirmed(startSeq: number, added: readonly HubFact[], meta: SyncMeta): Promise<void> {
      const conn = await db();
      const tx = conn.transaction([CONFIRMED, META], "readwrite");
      const store = tx.objectStore(CONFIRMED);
      for (let i = 0; i < added.length; i++) {
        const ev = added[i];
        if (ev) store.put({ seq: startSeq + i, ev });
      }
      tx.objectStore(META).put({
        key: STATE_KEY,
        seq: meta.seq,
        hubId: meta.hubId,
        pending: [...meta.pending],
      });
      await txDone(tx);
    },

    async savePending(meta: SyncMeta): Promise<void> {
      const conn = await db();
      const tx = conn.transaction([META], "readwrite");
      tx.objectStore(META).put({
        key: STATE_KEY,
        seq: meta.seq,
        hubId: meta.hubId,
        pending: [...meta.pending],
      });
      await txDone(tx);
    },
  };
}
