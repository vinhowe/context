// The renderer's LiveStore (docs/livestore.md), opened as main says: kept in the page's storage
// with its leader in a worker that every window shares, or (a test) all in memory, in the page.
import { makeInMemoryAdapter, makePersistedAdapter } from "@livestore/adapter-web";
import LiveStoreSharedWorker from "@livestore/adapter-web/shared-worker?sharedworker";
import { createStorePromise, type Store } from "@livestore/livestore";
import { makeHubSync } from "$shared/livestore/hubsync";
import { schema } from "$shared/livestore/schema";
import type { StoreOptions } from "$shared/ipc";
import LiveStoreWorker from "../livestore.worker.ts?worker";

export type LiveStore = Store<typeof schema>;

/** In memory (a test), nothing's there until the hub's log comes: opening waits for it, however
 *  long reading it in takes (the perf kit's heavy log, most of a minute), up to two minutes. */
const FIRST_PULL = { _tag: "Blocking", timeout: 120_000 } as const;

function adapterFor(o: StoreOptions) {
  if (o.storage === "memory")
    return makeInMemoryAdapter({
      clientId: o.device,
      ...(o.hub ? { sync: { backend: makeHubSync(), initialSyncOptions: FIRST_PULL } } : {}),
    });
  return makePersistedAdapter({
    storage: { type: "opfs" },
    worker: LiveStoreWorker,
    sharedWorker: LiveStoreSharedWorker,
    clientId: o.device,
  });
}

export function openStore(o: StoreOptions): Promise<LiveStore> {
  return createStorePromise({
    adapter: adapterFor(o),
    schema,
    storeId: o.store,
    disableDevtools: true,
    ...(o.hub ? { syncPayload: { url: o.hub } } : {}),
  });
}

/** What a raw query gave, as rows (it's unknown until looked at). */
export function rowsOf(got: unknown): readonly unknown[] {
  return Array.isArray(got) ? got : [];
}
