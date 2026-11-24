// LiveStore's sync backend over our hub's websocket (hub/src/hub.ts; docs/livestore.md). A pull
// is a connection that says hello from its cursor and hears the log from there (catching up, then
// live); a push says where it follows, and the hub takes it whole or says it's behind (LiveStore
// then pulls what came between, rebases, and pushes again). The hub's name rides along with every
// fact, so a hub whose log was started again is noticed.
import { Cause, Effect, Option, Queue, Stream, SubscriptionRef } from "effect";
import { BackendIdMismatchError, IsOfflineError, ServerAheadError, SyncBackend, UnknownError } from "@livestore/common";
import { EventSequenceNumber, type LiveStoreEvent } from "@livestore/common/schema";
import { parseHub, type HubSaid } from "./hubsaid";
import { toHub, toLive } from "./wire";

interface Meta {
  hub: string;
}
type PullItem = SyncBackend.PullResItem<Meta>;
type PullError = IsOfflineError | BackendIdMismatchError | UnknownError;
type PushError = IsOfflineError | UnknownError | ServerAheadError;

export interface HubSyncOptions {
  /** The hub's websocket, "ws://host:port/sync" (else the store's sync payload says, `{ url }`:
   *  the worker that syncs is built once, for any hub). */
  url?: string;
}

const urlIn = (payload: unknown): string | undefined =>
  typeof payload === "object" && payload !== null && "url" in payload && typeof payload.url === "string"
    ? payload.url
    : undefined;

const offline = (cause: unknown) => new IsOfflineError({ cause });

/** What a batch of the hub's says, for LiveStore: past `after` only, and how much more there is. */
function itemOf(m: Extract<HubSaid, { t: "events" }>, after: number): PullItem {
  const first = m.seq - m.events.length + 1;
  const meta = Option.some({ hub: m.hub ?? "" });
  const batch = m.events
    .map((f, i) => ({ eventEncoded: toLive(f, first + i), metadata: meta }))
    .filter((b) => b.eventEncoded.seqNum > after);
  const left = m.head === undefined ? 0 : Math.max(0, m.head - m.seq);
  return { batch, pageInfo: left > 0 ? SyncBackend.pageInfoMoreKnown(left) : SyncBackend.pageInfoNoMore };
}

function openSocket(url: string, after: number, device: string): WebSocket {
  const ws = new WebSocket(url);
  ws.onopen = () => {
    ws.send(JSON.stringify({ t: "hello", device, after }));
  };
  return ws;
}

type Cursor = Parameters<SyncBackend.SyncBackend<Meta>["pull"]>[0];

/** Pulls: each a connection hearing the log from its cursor; one that isn't live ends caught up. */
const puller =
  (url: string, device: string, connected: (on: boolean) => void) => (cursor: Cursor, options?: { live?: boolean }) =>
    Stream.callback<PullItem, PullError>((queue) =>
      Effect.gen(function* () {
        const after = Option.match(cursor, { onNone: () => 0, onSome: (c) => c.eventSequenceNumber });
        const knew = Option.getOrUndefined(Option.flatMap(cursor, (c) => Option.map(c.metadata, (m) => m.hub)));
        const ws = openSocket(url, after, device);
        yield* Effect.addFinalizer(() => Effect.sync(() => ws.close()));
        const fail = (e: PullError) => Queue.failCauseUnsafe(queue, Cause.fail(e));
        ws.addEventListener("open", () => connected(true));
        ws.addEventListener("close", (e) => {
          connected(false);
          fail(offline(e.reason || "closed"));
        });
        ws.addEventListener("message", (raw) => {
          const m = parseHub(raw.data);
          if (m?.t !== "events") return;
          if (knew && m.hub && m.hub !== knew)
            return fail(new BackendIdMismatchError({ expected: knew, received: m.hub }));
          Queue.offerUnsafe(queue, itemOf(m, after));
          if (options?.live !== true && (m.head === undefined || m.seq >= m.head)) Queue.endUnsafe(queue);
        });
      }),
    );

/** What the hub answered a push, for LiveStore. */
function answered(m: HubSaid | null, first: LiveStoreEvent.Global.Encoded): Effect.Effect<undefined, PushError> {
  if (!m) return Effect.fail(offline("closed"));
  if (m.t === "behind")
    return Effect.fail(
      new ServerAheadError({
        minimumExpectedNum: EventSequenceNumber.Global.make(m.seq + 1),
        providedNum: first.seqNum,
      }),
    );
  if (m.t === "error") return Effect.fail(new UnknownError({ cause: m.message }));
  return Effect.succeed(undefined);
}

/** Pushes, one at a time (as LiveStore makes them), over a connection opened when first needed
 *  (it hears nothing of the log). */
function pusher(url: string, device: string) {
  let ws: WebSocket | undefined;
  let answer: ((said: HubSaid | null) => void) | undefined;
  const socket = (): WebSocket => {
    if (ws && ws.readyState <= WebSocket.OPEN) return ws;
    const s = openSocket(url, Number.MAX_SAFE_INTEGER, device);
    s.addEventListener("message", (raw) => {
      const m = parseHub(raw.data);
      if (m && m.t !== "events") answer?.(m);
    });
    s.addEventListener("close", () => answer?.(null));
    return (ws = s);
  };
  const push = (batch: readonly LiveStoreEvent.Global.Encoded[]) =>
    Effect.callback<undefined, PushError>((resume) => {
      const first = batch[0];
      if (!first) return resume(Effect.succeed(undefined));
      const s = socket();
      const send = () => s.send(JSON.stringify({ t: "push", events: batch.map(toHub), after: first.seqNum - 1 }));
      if (s.readyState === WebSocket.OPEN) send();
      else s.addEventListener("open", send, { once: true });
      answer = (m) => {
        answer = undefined;
        resume(answered(m, first));
      };
    });
  return { push, close: () => ws?.close() };
}

/** How soon to try the hub again while it's out of reach. */
const PROBE_MS = 1000;

/** Whether the hub's in reach, said to LiveStore: out of reach, a connection tried every second,
 *  and in reach the moment one opens, which wakes LiveStore's pull at once (else it waits on its
 *  own timer, which grows to half a minute). */
function reach(url: string, device: string, said: (on: boolean) => void) {
  let on = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const probe = () => {
    timer = undefined;
    if (on || stopped) return;
    const ws = openSocket(url, Number.MAX_SAFE_INTEGER, device);
    ws.addEventListener("open", () => {
      ws.close();
      set(true);
    });
    ws.addEventListener("close", () => {
      if (!on && !stopped) timer ??= setTimeout(probe, PROBE_MS);
    });
  };
  const set = (v: boolean) => {
    on = v;
    said(v);
    if (!v && !stopped) timer ??= setTimeout(probe, PROBE_MS);
  };
  return {
    set,
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

export const makeHubSync =
  (o: HubSyncOptions = {}): SyncBackend.SyncBackendConstructor<Meta> =>
  ({ clientId, payload }) =>
    Effect.gen(function* () {
      const url = o.url ?? urlIn(payload);
      if (!url) return yield* new UnknownError({ cause: "no hub to sync with (the sync payload's url)" });
      const isConnected = yield* SubscriptionRef.make(false);
      const reached = reach(url, clientId, (on) => Effect.runSync(SubscriptionRef.set(isConnected, on)));
      const connected = reached.set;
      const pushes = pusher(url, clientId);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          pushes.close();
          reached.stop();
        }),
      );
      return SyncBackend.of<Meta>({
        connect: Effect.void,
        pull: puller(url, clientId, connected),
        push: pushes.push,
        ping: Effect.void,
        isConnected,
        metadata: { name: "hub", description: "Our hub (hub/), over its websocket" },
        supports: { pullPageInfoKnown: true, pullLive: true },
      });
    });
