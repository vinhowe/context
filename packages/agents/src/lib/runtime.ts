/**
 * The connection runtime: the desktop app's own backend when running inside it, else the server
 * that serves this page, plus any SSH machines saved in the desktop app. No offline cache, and
 * stand-ins that refuse T3 Connect, which Lite does not reach.
 */
import {
  Connection,
  ConnectionBlockedError,
  ConnectionTransientError,
  Connectivity,
  PrimaryConnectionRegistration,
  PrimaryConnectionTarget,
  Wakeups,
} from "@t3tools/client-runtime/connection";
import { fetchRemoteEnvironmentDescriptor } from "@t3tools/client-runtime/environment";
import { ClientCapabilities, Persistence, PlatformConnectionSource } from "@t3tools/client-runtime/platform";
import { layerRemoteHttpClient } from "@t3tools/client-runtime/rpc";
import { PRIMARY_LOCAL_ENVIRONMENT_ID, type DesktopBridge } from "@t3tools/contracts";
import { ShellSnapshotLoader } from "@t3tools/client-runtime/state/shell";
import { BoundedThreadSnapshotLoader, ThreadHistoryController } from "@t3tools/client-runtime/state/threads";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import { TokenStore } from "@t3tools/client-runtime/authorization";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { FetchHttpClient } from "effect/http";
import * as Socket from "effect/socket/Socket";
import { Atom } from "effect/reactivity";

import { layerCatalog } from "./catalog";
import { desktopBridge, onDesktopConnectionWakeup } from "./desktop";
import { sshGateway } from "./ssh";

/**
 * Where the server is. Inside the desktop app, its bridge names the app's backend once that has
 * started (null until then); in a browser, the server is this page's origin.
 */
function serverTarget(): { readonly httpBaseUrl: string; readonly wsBaseUrl: string } | null {
  if (desktopBridge) {
    const primary = desktopBridge
      .getLocalEnvironmentBootstraps()
      .find((entry) => entry.id === PRIMARY_LOCAL_ENVIRONMENT_ID);
    return primary?.httpBaseUrl && primary.wsBaseUrl
      ? { httpBaseUrl: primary.httpBaseUrl, wsBaseUrl: primary.wsBaseUrl }
      : null;
  }
  const origin = new URL(window.location.origin);
  const ws = new URL(origin);
  ws.protocol = origin.protocol === "https:" ? "wss:" : "ws:";
  return { httpBaseUrl: origin.toString(), wsBaseUrl: ws.toString() };
}

/**
 * In a browser, same-origin requests carry the session cookie that pairing set. In the desktop
 * app the backend is another origin and authorizes with the bridge's bearer token instead.
 */
const layerHttpClient = Layer.merge(
  layerRemoteHttpClient((input, init) => globalThis.fetch(input, init)),
  Layer.succeed(FetchHttpClient.RequestInit, {
    credentials: desktopBridge ? "same-origin" : "include",
  }),
);

const unsupported = (detail: string) => new ConnectionBlockedError({ reason: "unsupported", detail });

/** In the desktop app, the bridge's credential for this app's own server. */
const desktopToken = (bridge: DesktopBridge) =>
  Effect.tryPromise({
    try: () => bridge.getLocalEnvironmentBearerToken(),
    catch: (cause) =>
      new ConnectionTransientError({
        reason: "remote-unavailable",
        detail: `Could not read the desktop app's credential: ${String(cause)}`,
      }),
  }).pipe(Effect.asSome);

/** A service whose every method fails: T3 Connect, which needs a cloud session Lite lacks. */
function refusing<S extends object>(name: string): S {
  return new Proxy({} as S, {
    get: (_target, property) => {
      if (property === "relayUrl") return "http://relay.invalid";
      const fail = Effect.fail(unsupported(`${name} is not available in Context Agents.`));
      return Object.assign(() => fail, fail);
    },
  });
}

const layerStores = Layer.mergeAll(
  layerCatalog,
  // No offline cache: every load misses and the server snapshot is the only source.
  Layer.succeed(
    Persistence.EnvironmentCacheStore,
    Persistence.EnvironmentCacheStore.of({
      loadShell: () => Effect.succeedNone,
      saveShell: () => Effect.void,
      loadThread: () => Effect.succeedNone,
      saveThread: () => Effect.void,
      removeThread: () => Effect.void,
      loadServerConfig: () => Effect.succeedNone,
      saveServerConfig: () => Effect.void,
      loadVcsRefs: () => Effect.succeedNone,
      saveVcsRefs: () => Effect.void,
      removeVcsRefs: () => Effect.void,
      clearVcsRefs: () => Effect.void,
      clear: () => Effect.void,
    }),
  ),
  Layer.succeed(
    TokenStore.RemoteDpopAccessTokenStore,
    TokenStore.RemoteDpopAccessTokenStore.of({
      get: () => Effect.succeedNone,
      put: () => Effect.void,
      remove: () => Effect.void,
    }),
  ),
);

const hasBrowserGlobals = typeof window !== "undefined" && typeof document !== "undefined";

interface NetworkInformationLike extends EventTarget {
  readonly type?: string;
}

/**
 * Fan out a single underlying DOM/IPC listener across all concurrent Effect `Stream` subscribers.
 * Prevents per-environment / per-thread stream subscriptions from multiplying `ipcRenderer` or
 * `window`/`document` listeners (which otherwise trips EventEmitter MaxListenersExceededWarning).
 */
function createSharedEventStream<T>(attach: (emit: (value: T) => void) => () => void): Stream.Stream<T> {
  const listeners = new Set<(value: T) => void>();
  let detach: (() => void) | null = null;
  const emit = (value: T) => {
    for (const listener of listeners) listener(value);
  };
  return Stream.callback<T>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const listener = (value: T) => {
          Queue.offerUnsafe(queue, value);
        };
        listeners.add(listener);
        if (listeners.size === 1) detach = attach(emit);
        return listener;
      }),
      (listener) =>
        Effect.sync(() => {
          listeners.delete(listener);
          if (listeners.size === 0 && detach) {
            const stop = detach;
            detach = null;
            stop();
          }
        }),
    ).pipe(Effect.asVoid),
  );
}

const sharedConnectivityChanges = hasBrowserGlobals
  ? createSharedEventStream<"online" | "offline">((emit) => {
      const onOnline = () => emit("online");
      const onOffline = () => emit("offline");
      window.addEventListener("online", onOnline);
      window.addEventListener("offline", onOffline);
      const stopDesktop = onDesktopConnectionWakeup((event) => emit(event.online ? "online" : "offline"));
      return () => {
        window.removeEventListener("online", onOnline);
        window.removeEventListener("offline", onOffline);
        stopDesktop();
      };
    })
  : Stream.empty;

const sharedWakeupChanges = hasBrowserGlobals
  ? createSharedEventStream<"application-active" | "application-active-long" | "network-changed">((emit) => {
      const onVisibility = () => {
        if (document.visibilityState === "visible") emit("application-active");
      };
      document.addEventListener("visibilitychange", onVisibility);

      const connection =
        typeof navigator === "undefined"
          ? undefined
          : (navigator as Navigator & { readonly connection?: NetworkInformationLike }).connection;
      let previousType = connection?.type;
      const onNetworkChange = () => {
        const type = connection?.type;
        if (type === undefined || type === previousType) return;
        previousType = type;
        emit("network-changed");
      };
      if (connection?.type !== undefined) connection.addEventListener("change", onNetworkChange);

      const stopDesktop = onDesktopConnectionWakeup((event) => emit(event.reason));
      return () => {
        document.removeEventListener("visibilitychange", onVisibility);
        if (connection?.type !== undefined) connection.removeEventListener("change", onNetworkChange);
        stopDesktop();
      };
    })
  : Stream.empty;

const layerBrowser = Layer.mergeAll(
  Connectivity.layer({
    status: Effect.sync(() => (typeof navigator === "undefined" || navigator.onLine ? "online" : "offline")),
    changes: sharedConnectivityChanges,
  }),
  Wakeups.layer({
    changes: sharedWakeupChanges,
  }),
  Socket.layerWebSocketConstructorGlobal,
);

const layerCapabilities = Layer.mergeAll(
  Layer.succeed(
    ClientCapabilities.ClientPresentation,
    ClientCapabilities.ClientPresentation.of({
      metadata: {
        label: "Context Agents",
        deviceType: "desktop",
        surface: desktopBridge ? "desktop" : "web",
      },
    }),
  ),
  Layer.succeed(
    ClientCapabilities.CloudSession,
    ClientCapabilities.CloudSession.of({
      identity: Effect.succeedNone,
      clerkToken: Effect.fail(unsupported("Context Agents has no T3 Connect session.")),
    }),
  ),
  Layer.succeed(
    ClientCapabilities.RelayDeviceIdentity,
    ClientCapabilities.RelayDeviceIdentity.of({ deviceId: Effect.succeedNone }),
  ),
  // In a browser the session cookie authenticates; in the desktop app, the bridge's token.
  Layer.succeed(
    ClientCapabilities.PrimaryEnvironmentAuth,
    ClientCapabilities.PrimaryEnvironmentAuth.of({
      bearerToken: desktopBridge ? desktopToken(desktopBridge) : Effect.succeedNone,
    }),
  ),
  Layer.succeed(ClientCapabilities.SshEnvironmentGateway, ClientCapabilities.SshEnvironmentGateway.of(sshGateway)),
  Layer.succeed(ManagedRelay.ManagedRelayClient, refusing<ManagedRelay.ManagedRelayClient["Service"]>("T3 Connect")),
  Layer.succeed(
    ManagedRelay.ManagedRelayDpopSigner,
    refusing<ManagedRelay.ManagedRelayDpopSigner["Service"]>("T3 Connect"),
  ),
);

/** Registers this app's own server, once it is up and its descriptor answers. */
const layerServerSource = Layer.effect(
  PlatformConnectionSource.PlatformConnectionSource,
  Effect.sync(() => {
    const registration = Effect.gen(function* () {
      const target = serverTarget();
      if (target === null) {
        return yield* new ConnectionTransientError({
          reason: "remote-unavailable",
          detail: "The desktop backend is still starting.",
        });
      }
      const descriptor = yield* fetchRemoteEnvironmentDescriptor({
        httpBaseUrl: target.httpBaseUrl,
      });
      return new PrimaryConnectionRegistration({
        target: new PrimaryConnectionTarget({
          environmentId: descriptor.environmentId,
          label: descriptor.label,
          httpBaseUrl: target.httpBaseUrl,
          wsBaseUrl: target.wsBaseUrl,
        }),
      });
    }).pipe(Effect.provide(layerHttpClient), Effect.retry(Schedule.spaced("2 seconds")), Effect.orDie);
    return PlatformConnectionSource.PlatformConnectionSource.of({
      registrations: Stream.fromEffect(registration).pipe(Stream.map((entry) => [entry])),
    });
  }),
);

const layerPlatform = Layer.mergeAll(
  layerStores,
  layerBrowser,
  layerCapabilities,
  layerServerSource,
  layerHttpClient,
  SecureRandom.layerWebCrypto,
);

const layerSnapshotLoader = Layer.mergeAll(
  BoundedThreadSnapshotLoader.layer,
  ShellSnapshotLoader.layer,
  ThreadHistoryController.layer,
);

const layer = layerSnapshotLoader.pipe(Layer.provideMerge(Connection.layer), Layer.provideMerge(layerPlatform));

export const runtime = Atom.runtime(layer);
