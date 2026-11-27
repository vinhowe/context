/**
 * Saved machines live in the desktop app's connection catalog, the document the full app reads,
 * so a machine added in either shows in both. A browser saves nothing. Relay routes stay in the
 * document but are never connected: Lite cannot reach T3 Connect.
 */
import { ConnectionTransientError, CredentialStore, ProfileStore } from "@t3tools/client-runtime/connection";
import {
  ConnectionCatalogDocument,
  EMPTY_CONNECTION_CATALOG_DOCUMENT,
  Persistence,
  registerConnectionInCatalog,
  removeCatalogValue,
  removeConnectionFromCatalog,
  replaceCatalogValue,
  setConnectionEnabledInCatalog,
  setRoutesInCatalog,
} from "@t3tools/client-runtime/platform";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { desktopBridge } from "./desktop";

type Document = typeof ConnectionCatalogDocument.Type;
const DocumentJson = Schema.fromJsonString(ConnectionCatalogDocument);
const decode = Schema.decodeUnknownEffect(DocumentJson);
const encode = Schema.encodeEffect(DocumentJson);

/**
 * True once the desktop app refused to store the catalog (its OS keychain is unavailable, as in
 * an unsigned dev build). Machines then live only in memory until Lite reloads; tokens are never
 * written anywhere less safe.
 */
export const catalogStatus = { unsaved: false };

const storeError = (what: string, cause: unknown) =>
  new ConnectionTransientError({
    reason: "remote-unavailable",
    detail: `Could not ${what} the saved machines: ${String(cause)}`,
  });

interface Backend {
  readonly read: () => Promise<string | null>;
  readonly write: (raw: string) => Promise<boolean>;
}

function backend(): Backend {
  const bridge = desktopBridge;
  if (bridge) {
    return {
      read: () => bridge.getConnectionCatalog(),
      write: (raw) => bridge.setConnectionCatalog(raw),
    };
  }
  let memory: string | null = null;
  return {
    read: () => Promise.resolve(memory),
    write: (raw) => {
      memory = raw;
      return Promise.resolve(true);
    },
  };
}

const makeCatalog = Effect.gen(function* () {
  const store = backend();
  const lock = yield* Semaphore.make(1);
  let cached: Document | null = null;

  const load = Effect.gen(function* () {
    if (cached) return cached;
    const raw = yield* Effect.tryPromise({ try: store.read, catch: (e) => storeError("load", e) });
    // A document this build cannot read is left alone, not overwritten: the full app owns it too.
    cached =
      raw === null || raw.trim() === ""
        ? EMPTY_CONNECTION_CATALOG_DOCUMENT
        : yield* decode(raw).pipe(Effect.mapError((e) => storeError("read", e)));
    return cached;
  });
  const read = lock.withPermits(1)(load);
  const update = (transform: (document: Document) => Document) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const next = transform(yield* load);
        const raw = yield* encode(next).pipe(Effect.mapError((e) => storeError("encode", e)));
        const stored = yield* Effect.tryPromise({
          try: () => store.write(raw),
          catch: (e) => storeError("save", e),
        });
        if (!stored) {
          catalogStatus.unsaved = true;
          yield* Effect.logWarning("The desktop app's secure storage is unavailable; machines are kept in memory.");
        }
        cached = next;
      }),
    );
  return { read, update };
});

const persistence = (operation: Persistence.ConnectionPersistenceError["operation"]) =>
  Effect.mapError(
    (cause: ConnectionTransientError) =>
      new Persistence.ConnectionPersistenceError({ operation, message: cause.detail }),
  );

type Catalog = Effect.Success<typeof makeCatalog>;

const targetStore = (catalog: Catalog) =>
  Persistence.ConnectionTargetStore.of({
    list: catalog.read.pipe(
      Effect.map((document) => document.targets.filter((target) => target._tag !== "RelayConnectionTarget")),
      persistence("list-targets"),
    ),
    listDisabled: catalog.read.pipe(
      Effect.map((document) => document.disabledEnvironmentIds),
      persistence("list-disabled-targets"),
    ),
  });

const registrationStore = (catalog: Catalog) =>
  Persistence.ConnectionRegistrationStore.of({
    register: (registration, routes) =>
      catalog
        .update((document) => registerConnectionInCatalog(document, registration, routes))
        .pipe(persistence("register-connection")),
    setRoutes: (environmentId, routes) =>
      catalog
        .update((document) => setRoutesInCatalog(document, environmentId, routes))
        .pipe(persistence("set-connection-routes")),
    remove: (environmentId) =>
      catalog
        .update((document) => removeConnectionFromCatalog(document, environmentId))
        .pipe(persistence("remove-connection")),
    setEnabled: (environmentId, enabled) =>
      catalog
        .update((document) => setConnectionEnabledInCatalog(document, environmentId, enabled))
        .pipe(persistence("set-connection-enabled")),
  });

const profileStore = (catalog: Catalog) =>
  ProfileStore.make({
    get: (connectionId) =>
      catalog.read.pipe(
        Effect.map((document) =>
          Option.fromUndefinedOr(document.profiles.find((p) => p.connectionId === connectionId)),
        ),
      ),
    put: (profile) =>
      catalog.update((document) => ({
        ...document,
        profiles: replaceCatalogValue(document.profiles, (p) => p.connectionId, profile),
      })),
    remove: (connectionId) =>
      catalog.update((document) => ({
        ...document,
        profiles: removeCatalogValue(document.profiles, (p) => p.connectionId, connectionId),
      })),
  });

const credentialStore = (catalog: Catalog) =>
  CredentialStore.make({
    get: (connectionId) =>
      catalog.read.pipe(
        Effect.map((document) =>
          Option.fromUndefinedOr(document.credentials.find((entry) => entry.connectionId === connectionId)?.credential),
        ),
      ),
    put: (connectionId, credential) =>
      catalog.update((document) => ({
        ...document,
        credentials: replaceCatalogValue(document.credentials, (c) => c.connectionId, { connectionId, credential }),
      })),
    remove: (connectionId) =>
      catalog.update((document) => ({
        ...document,
        credentials: removeCatalogValue(document.credentials, (c) => c.connectionId, connectionId),
      })),
  });

/** The four connection stores client-runtime asks for, all kept in the one catalog document. */
export const layerCatalog = Layer.effectContext(
  makeCatalog.pipe(
    Effect.map((catalog) =>
      Context.make(Persistence.ConnectionTargetStore, targetStore(catalog)).pipe(
        Context.add(Persistence.ConnectionRegistrationStore, registrationStore(catalog)),
        Context.add(ProfileStore.ConnectionProfileStore, profileStore(catalog)),
        Context.add(CredentialStore.ConnectionCredentialStore, credentialStore(catalog)),
      ),
    ),
  ),
);
