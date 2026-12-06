import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { CanvasSyncTransport } from "./sync.ts";
import type { CanvasBridge } from "./wasm/bridge.ts";

const noop = (): void => undefined;

class FakeWebSocket {
  static readonly OPEN = 1;
  static instances: FakeWebSocket[] = [];
  readyState = FakeWebSocket.OPEN;
  private listeners = new Map<string, ((event: { code?: number; data?: unknown }) => void)[]>();
  closed = false;
  readonly url: string;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: string, cb: (event: { code?: number; data?: unknown }) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(cb);
    this.listeners.set(type, list);
  }

  close(): void {
    this.closed = true;
  }

  send(_raw: string): void {
    noop();
  }

  emitOpen(): void {
    for (const cb of this.listeners.get("open") ?? []) cb({});
  }

  emitMessage(data: string): void {
    for (const cb of this.listeners.get("message") ?? []) cb({ data });
  }

  emitClose(code: number): void {
    for (const cb of this.listeners.get("close") ?? []) cb({ code });
  }
}

function makeFakeBridge(): CanvasBridge {
  return {
    canvas: {
      callJson: () => "null",
      syncPendingCount: () => 0,
      queuePresence: noop,
    },
    drainSyncOutbox: () => [],
    receiveSyncMsg: () => false,
  } as unknown as CanvasBridge;
}

const g = globalThis as Record<string, unknown>;
const prevWindow = g.window;
const prevWebSocket = g.WebSocket;

afterEach(() => {
  FakeWebSocket.instances = [];
  g.window = prevWindow;
  g.WebSocket = prevWebSocket;
});

function installGlobals(scheduledTimers: number[], timerCallbacks?: (() => void)[]): void {
  g.WebSocket = FakeWebSocket;
  g.window = {
    location: { protocol: "http:", host: "127.0.0.1:5175", search: "" },
    setTimeout: (cb: () => void, ms: number) => {
      scheduledTimers.push(ms);
      timerCallbacks?.push(cb);
      return scheduledTimers.length;
    },
    clearTimeout: noop,
  };
}

void describe("CanvasSyncTransport close code handling", () => {
  void it("stops reconnecting and fires onBoardDeleted on WS close 4004", () => {
    const timers: number[] = [];
    installGlobals(timers);
    let deletedCount = 0;
    let authErrors = 0;
    const transport = new CanvasSyncTransport(makeFakeBridge(), "brd_1", {
      onStatusChange: noop,
      onRemoteUpdate: noop,
      onAuthError: () => {
        authErrors += 1;
      },
      onBoardDeleted: () => {
        deletedCount += 1;
      },
    });
    transport.start();
    const ws = FakeWebSocket.instances[0];
    assert.ok(ws);
    ws.emitClose(4004);

    assert.equal(deletedCount, 1);
    assert.equal(authErrors, 0);
    assert.equal(timers.length, 0);

    transport.start();
    assert.equal(FakeWebSocket.instances.length, 1);
  });

  void it("preserves 4001/4003 auth errors and reconnects on normal 1006 owner close", () => {
    const timers: number[] = [];
    installGlobals(timers);
    const authReasons: string[] = [];
    const t1 = new CanvasSyncTransport(makeFakeBridge(), "brd_1", {
      onStatusChange: noop,
      onRemoteUpdate: noop,
      onAuthError: (reason) => authReasons.push(reason),
    });
    t1.start();
    FakeWebSocket.instances[0]?.emitClose(4001);
    assert.deepEqual(authReasons, ["expired"]);
    assert.equal(timers.length, 0);

    const t2 = new CanvasSyncTransport(makeFakeBridge(), "brd_2", {
      onStatusChange: noop,
      onRemoteUpdate: noop,
      onAuthError: (reason) => authReasons.push(reason),
    });
    t2.start();
    FakeWebSocket.instances[1]?.emitClose(4003);
    assert.deepEqual(authReasons, ["expired", "revoked"]);
    assert.equal(timers.length, 0);

    const t3 = new CanvasSyncTransport(makeFakeBridge(), "brd_3", {
      onStatusChange: noop,
      onRemoteUpdate: noop,
    });
    t3.start();
    FakeWebSocket.instances[2]?.emitClose(1006);
    assert.equal(timers.length, 1);
    t3.dispose();
  });

  void it("does not flash online or reset backoff when socket opens and drops before first server message", () => {
    const timers: number[] = [];
    const callbacks: (() => void)[] = [];
    installGlobals(timers, callbacks);
    const statuses: string[] = [];
    const transport = new CanvasSyncTransport(makeFakeBridge(), "brd_big", {
      onStatusChange: (status) => statuses.push(status),
      onRemoteUpdate: noop,
    });
    transport.start();

    // 3 consecutive open -> immediate close cycles without a server message:
    // must never emit "online" and backoff must double 500 -> 1000 -> 2000.
    for (let i = 0; i < 3; i += 1) {
      const ws = FakeWebSocket.instances[i];
      assert.ok(ws);
      ws.emitOpen();
      ws.emitClose(1006);
      callbacks[i]?.();
    }
    assert.deepEqual(timers, [500, 1000, 2000]);
    assert.equal(statuses.includes("online"), false);

    // Once a valid server message arrives, status becomes online and backoff resets to 500.
    const healthy = FakeWebSocket.instances[3];
    assert.ok(healthy);
    healthy.emitOpen();
    healthy.emitMessage(JSON.stringify({ type: "peer_presence", peers: [] }));
    assert.equal(statuses.at(-1), "online");

    healthy.emitClose(1006);
    assert.deepEqual(timers, [500, 1000, 2000, 500]);
    transport.dispose();
  });

  void it("hydrates CANV1 snapshot from cache + conditional HTTP 304 before opening WebSocket", async () => {
    const timers: number[] = [];
    installGlobals(timers);
    const fakeCanv1 = new Uint8Array([0x43, 0x41, 0x4e, 0x56, 1, 0, 0, 0, 0]);
    const cacheMap = new Map<string, Uint8Array>([["brd_cached", fakeCanv1]]);
    let seq = 0n;
    const receivedBins: Uint8Array[] = [];
    const bridge = {
      canvas: {
        callJson: () => "null",
        syncPendingCount: () => 0,
        queuePresence: noop,
        lastSeenSeq: () => seq,
        receiveSnapshotBin: (bytes: Uint8Array) => {
          receivedBins.push(bytes);
          seq = 24n;
          return true;
        },
        exportSnapshotBin: () => fakeCanv1,
      },
      drainSyncOutbox: () => [],
      receiveSyncMsg: () => false,
    } as unknown as CanvasBridge;

    const seenInm: (string | null)[] = [];
    const fetchMock: typeof fetch = (_input, init) => {
      const hdrs = new Headers(init?.headers);
      seenInm.push(hdrs.get("If-None-Match"));
      return Promise.resolve(new Response(null, { status: 304, headers: { ETag: '"seq-24"' } }));
    };

    let remoteUpdates = 0;
    const transport = new CanvasSyncTransport(
      bridge,
      "brd_cached",
      {
        onStatusChange: noop,
        onRemoteUpdate: () => {
          remoteUpdates += 1;
        },
      },
      {
        snapshotCache: {
          load: (id) => Promise.resolve(cacheMap.get(id) ?? null),
          save: (id, b) => {
            cacheMap.set(id, b);
            return Promise.resolve();
          },
          remove: (id) => {
            cacheMap.delete(id);
            return Promise.resolve();
          },
        },
        fetchFn: fetchMock,
      },
    );

    transport.start();
    for (let i = 0; i < 8; i++) await Promise.resolve();

    assert.equal(receivedBins.length, 1);
    assert.equal(remoteUpdates, 1);
    assert.deepEqual(seenInm, ['"seq-24"']);
    assert.equal(FakeWebSocket.instances.length, 1);
    transport.dispose();
  });

  void it("evicts corrupt cached snapshots and still connects when cache load or decode fails", async () => {
    const timers: number[] = [];
    installGlobals(timers);
    const corruptCanv1 = new Uint8Array([0x43, 0x41, 0x4e, 0x56, 9, 9, 9, 9, 9]);
    const removed: string[] = [];
    const seenInm: (string | null)[] = [];
    const bridge = {
      canvas: {
        callJson: () => "null",
        syncPendingCount: () => 0,
        queuePresence: noop,
        lastSeenSeq: () => 0n,
        receiveSnapshotBin: () => {
          throw new Error("lz4 decode failed");
        },
      },
      drainSyncOutbox: () => [],
      receiveSyncMsg: () => false,
    } as unknown as CanvasBridge;

    const fetchMock: typeof fetch = (_input, init) => {
      seenInm.push(new Headers(init?.headers).get("If-None-Match"));
      return Promise.resolve(new Response(null, { status: 500 }));
    };

    const t1 = new CanvasSyncTransport(
      bridge,
      "brd_corrupt",
      { onStatusChange: noop, onRemoteUpdate: noop },
      {
        snapshotCache: {
          load: () => Promise.resolve(corruptCanv1),
          save: () => Promise.resolve(),
          remove: (id) => {
            removed.push(id);
            return Promise.resolve();
          },
        },
        fetchFn: fetchMock,
      },
    );
    t1.start();
    for (let i = 0; i < 8; i++) await Promise.resolve();
    assert.deepEqual(removed, ["brd_corrupt"]);
    assert.deepEqual(seenInm, [null]);
    assert.equal(FakeWebSocket.instances.length, 1);
    t1.dispose();

    const t2 = new CanvasSyncTransport(
      makeFakeBridge(),
      "brd_cache_throw",
      { onStatusChange: noop, onRemoteUpdate: noop },
      {
        snapshotCache: {
          load: () => Promise.reject(new Error("idb unavailable")),
          save: () => Promise.resolve(),
          remove: () => Promise.resolve(),
        },
        fetchFn: () => Promise.reject(new Error("offline")),
      },
    );
    t2.start();
    for (let i = 0; i < 8; i++) await Promise.resolve();
    assert.equal(FakeWebSocket.instances.length, 2);
    t2.dispose();
  });

  void it("ignores duplicate start, stale socket closes, send throws, and disposed guest probes", async () => {
    const timers: number[] = [];
    const callbacks: (() => void)[] = [];
    installGlobals(timers, callbacks);
    let disconnected = 0;
    let shouldSendThrow = false;
    const bridge = {
      canvas: {
        callJson: (raw: string) => {
          if ((JSON.parse(raw) as { op: string }).op === "sync_disconnected") disconnected += 1;
          return "null";
        },
        syncPendingCount: () => 0,
        queuePresence: noop,
      },
      drainSyncOutbox: () => (shouldSendThrow ? ['{"type":"op"}'] : []),
      receiveSyncMsg: () => false,
    } as unknown as CanvasBridge;

    const statuses: string[] = [];
    const transport = new CanvasSyncTransport(bridge, "brd_guard", {
      onStatusChange: (status) => statuses.push(status),
      onRemoteUpdate: noop,
    });
    transport.start();
    transport.start();
    assert.equal(FakeWebSocket.instances.length, 1);

    const first = FakeWebSocket.instances[0]!;
    first.emitClose(1006);
    assert.equal(disconnected, 1);
    callbacks[0]?.();
    assert.equal(FakeWebSocket.instances.length, 2);

    // Late close from superseded socket must not disrupt the live replacement socket.
    first.emitClose(1006);
    assert.equal(disconnected, 1);
    assert.equal(timers.length, 1);

    // Throwing ws.send must close socket cleanly and emit offline without throwing.
    const second = FakeWebSocket.instances[1]!;
    second.send = () => {
      throw new Error("InvalidStateError");
    };
    shouldSendThrow = true;
    assert.doesNotThrow(() => transport.flushOutbox());
    assert.equal(second.closed, true);
    assert.equal(statuses.at(-1), "offline");
    transport.dispose();

    // Guest auth probe after dispose must not fire onAuthError or schedule reconnect.
    let resolveProbe!: (res: Response) => void;
    const authErrors: string[] = [];
    const guest = new CanvasSyncTransport(
      makeFakeBridge(),
      "brd_guest",
      {
        onStatusChange: noop,
        onRemoteUpdate: noop,
        onAuthError: (reason) => authErrors.push(reason),
      },
      {
        isGuest: true,
        snapshotCache: {
          load: () => Promise.resolve(null),
          save: () => Promise.resolve(),
          remove: () => Promise.resolve(),
        },
        fetchFn: (input) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          if (url.includes("/api/session")) {
            return new Promise<Response>((r) => {
              resolveProbe = r;
            });
          }
          return Promise.resolve(new Response(null, { status: 500 }));
        },
      },
    );
    guest.start();
    for (let i = 0; i < 8; i++) await Promise.resolve();
    const guestWs = FakeWebSocket.instances.at(-1)!;
    const timersBefore = timers.length;
    guestWs.emitClose(1006);
    guest.dispose();
    resolveProbe(new Response(null, { status: 403 }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    assert.deepEqual(authErrors, []);
    assert.equal(timers.length, timersBefore);
  });

  void it("aborts hydration on dispose, blocks post-terminal callbacks, and reconnects after ws_send_failed close", async () => {
    const timers: number[] = [];
    installGlobals(timers);
    let hydrateSignal: AbortSignal | undefined;
    let resolveHydrate!: (res: Response) => void;
    const tHydrate = new CanvasSyncTransport(
      makeFakeBridge(),
      "brd_abort",
      { onStatusChange: noop, onRemoteUpdate: noop },
      {
        snapshotCache: {
          load: () => Promise.resolve(null),
          save: () => Promise.resolve(),
          remove: () => Promise.resolve(),
        },
        fetchFn: (_input, init) => {
          hydrateSignal = init?.signal ?? undefined;
          return new Promise<Response>((r) => {
            resolveHydrate = r;
          });
        },
      },
    );
    tHydrate.start();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    assert.ok(hydrateSignal);
    assert.equal(hydrateSignal.aborted, false);
    tHydrate.dispose();
    assert.equal(hydrateSignal.aborted, true);
    resolveHydrate(new Response(null, { status: 200 }));
    for (let i = 0; i < 6; i++) await Promise.resolve();
    assert.equal(FakeWebSocket.instances.length, 0);

    // Terminal board_deleted blocks duplicate close, stale open, and sendPresence.
    let deletedCount = 0;
    let presenceQueued = 0;
    const bridge = {
      canvas: {
        callJson: () => "null",
        syncPendingCount: () => 0,
        queuePresence: () => {
          presenceQueued += 1;
        },
      },
      drainSyncOutbox: () => ['{"type":"op"}'],
      receiveSyncMsg: () => false,
    } as unknown as CanvasBridge;
    const tTerm = new CanvasSyncTransport(bridge, "brd_term", {
      onStatusChange: noop,
      onRemoteUpdate: noop,
      onBoardDeleted: () => {
        deletedCount += 1;
      },
    });
    tTerm.start();
    const wsTerm = FakeWebSocket.instances[0]!;
    wsTerm.emitClose(4004);
    wsTerm.emitOpen();
    wsTerm.emitClose(4004);
    wsTerm.emitClose(1006);
    tTerm.sendPresence(10, 20, true, true);
    assert.equal(deletedCount, 1);
    assert.equal(presenceQueued, 0);
    assert.equal(timers.length, 0);

    // ws_send_failed enters closing; async browser close event on that socket schedules backoff.
    const tSend = new CanvasSyncTransport(bridge, "brd_send", { onStatusChange: noop, onRemoteUpdate: noop });
    tSend.start();
    const wsSend = FakeWebSocket.instances[1]!;
    wsSend.send = () => {
      throw new Error("closing");
    };
    tSend.flushOutbox();
    assert.equal(wsSend.closed, true);
    assert.equal(timers.length, 0);
    wsSend.emitOpen();
    wsSend.emitClose(1006);
    assert.equal(timers.length, 1);
    tSend.dispose();
  });
});
