/** IndexedDB persistent cache for `CANV1` (`postcard` + `lz4_flex`) binary board snapshots. */
import { idbRead, idbWrite, openIdbDatabase } from "./idb-store.ts";

const DB_NAME = "canvas-snapshots-v1";
const STORE_NAME = "snapshots";

function isCanv1Bytes(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 9 && bytes[0] === 0x43 && bytes[1] === 0x41 && bytes[2] === 0x4e && bytes[3] === 0x56;
}

function openSnapshotDb(): Promise<IDBDatabase | null> {
  return openIdbDatabase(typeof indexedDB !== "undefined" ? indexedDB : null, {
    name: DB_NAME,
    version: 1,
    storeName: STORE_NAME,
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
  const result = await idbRead(db, STORE_NAME, boardId, {
    decode: decodeCachedValue,
    fallback: { bytes: null, corrupt: false },
    closeAfter: true,
  });
  if (result.corrupt) void deleteCachedSnapshot(boardId);
  return result.bytes;
}

/** Persist a `CANV1` binary snapshot for `boardId` in IndexedDB. */
export async function saveCachedSnapshot(boardId: string, bytes: Uint8Array): Promise<void> {
  if (!isCanv1Bytes(bytes)) return;
  const db = await openSnapshotDb();
  if (!db) return;
  await idbWrite(db, STORE_NAME, (store) => store.put(bytes, boardId), true);
}

/** Delete any cached snapshot for a deleted board. */
export async function deleteCachedSnapshot(boardId: string): Promise<void> {
  const db = await openSnapshotDb();
  if (!db) return;
  await idbWrite(db, STORE_NAME, (store) => store.delete(boardId), true);
}
