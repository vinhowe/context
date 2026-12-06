import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  type BoardSessionCallbacks,
  type BoardSessionDeps,
  type BoardSessionHooks,
  createBoardSessionManager,
  listenPopState,
  pickFallbackBoard,
  readBoardIdFromUrl,
  type SessionBridge,
  type SessionRenderer,
  type SessionSync,
  writeBoardIdToUrl,
} from "./board-session.ts";
import type { BoardSummary } from "./boards-api.ts";

const noop = (): void => undefined;

interface MockBridge extends SessionBridge {
  boardId: string;
  appliedPrefs: string[];
  readOnlyFlags: boolean[];
  toolModes: string[];
  disposed: boolean;
}

interface MockSync extends SessionSync {
  boardId: string;
  started: boolean;
  disposed: boolean;
  callbacks: BoardSessionCallbacks;
}

function makeBoard(id: string, title: string, archived = false): BoardSummary {
  return {
    id,
    title,
    parent_folder_id: null,
    tags: [],
    archived,
    server_seq: 1,
    node_count: 0,
    created_at_ms: 1,
    updated_at_ms: 1,
  };
}

function makeBridge(id: string, onDispose: (id: string) => void = noop): MockBridge {
  const b: MockBridge = {
    boardId: id,
    appliedPrefs: [],
    readOnlyFlags: [],
    toolModes: [],
    disposed: false,
    canvas: {
      callJson: (raw) => {
        const req = JSON.parse(raw) as { op: string; prefs_json?: string; read_only?: boolean; mode?: string };
        if (req.op === "apply_tool_prefs" && req.prefs_json !== undefined) b.appliedPrefs.push(req.prefs_json);
        if (req.op === "set_read_only" && req.read_only !== undefined) b.readOnlyFlags.push(req.read_only);
        if (req.op === "set_tool_mode" && req.mode !== undefined) b.toolModes.push(req.mode);
        return "null";
      },
    },
    dispose: () => {
      b.disposed = true;
      onDispose(id);
    },
  };
  return b;
}

function makeSync(boardId: string, callbacks: BoardSessionCallbacks, onEvent: (kind: string) => void = noop): MockSync {
  const s: MockSync = {
    boardId,
    started: false,
    disposed: false,
    callbacks,
    start: () => {
      s.started = true;
      onEvent(`sync.start:${boardId}`);
    },
    dispose: () => {
      s.disposed = true;
      onEvent(`sync.dispose:${boardId}`);
    },
  };
  return s;
}

function makeBaseHooks(
  overrides: Partial<BoardSessionHooks<MockBridge, SessionRenderer, MockSync>> = {},
): BoardSessionHooks<MockBridge, SessionRenderer, MockSync> {
  return {
    getToolMode: () => "select",
    onSessionResolved: noop,
    onResourcesChanged: noop,
    onBoardReady: noop,
    onMetadataChanged: noop,
    onStatusChange: noop,
    onRemoteUpdate: noop,
    onBoardDeletedNotice: noop,
    resetOverlays: noop,
    resetInput: noop,
    ...overrides,
  };
}

const g = globalThis as Record<string, unknown>;
const prevWindow = g.window;

afterEach(() => {
  g.window = prevWindow;
});

void describe("board-session URL helpers", () => {
  void it("reads board id from query string and defaults to home", () => {
    assert.equal(readBoardIdFromUrl("?board=brd_abc&guest=1"), "brd_abc");
    assert.equal(readBoardIdFromUrl("?board=%20%20"), "home");
    assert.equal(readBoardIdFromUrl(""), "home");
  });

  void it("writes board id via pushState/replaceState preserving other params and listens to popstate", () => {
    const pushed: string[] = [];
    const replaced: string[] = [];
    const listeners = new Map<string, () => void>();
    const loc = { href: "http://localhost:5175/?server=ws://x&board=home", search: "?server=ws://x&board=home" };
    g.window = {
      location: loc,
      history: {
        pushState: (_s: unknown, _t: string, url: URL) => {
          loc.href = url.toString();
          loc.search = url.search;
          pushed.push(url.search);
        },
        replaceState: (_s: unknown, _t: string, url: URL) => {
          loc.href = url.toString();
          loc.search = url.search;
          replaced.push(url.search);
        },
      },
      addEventListener: (ev: string, fn: () => void) => listeners.set(ev, fn),
      removeEventListener: (ev: string) => listeners.delete(ev),
    };

    writeBoardIdToUrl("home", false);
    assert.equal(pushed.length, 0);
    writeBoardIdToUrl("brd_2", false);
    assert.deepEqual(pushed, ["?server=ws%3A%2F%2Fx&board=brd_2"]);
    writeBoardIdToUrl("brd_3", true);
    assert.deepEqual(replaced, ["?server=ws%3A%2F%2Fx&board=brd_3"]);

    const seen: string[] = [];
    const unsub = listenPopState((id) => seen.push(id));
    loc.search = "?board=brd_pop";
    listeners.get("popstate")?.();
    assert.deepEqual(seen, ["brd_pop"]);
    unsub();
    assert.equal(listeners.has("popstate"), false);
  });

  void it("pickFallbackBoard skips deleted and archived boards and returns null if none remain", () => {
    const boards = [makeBoard("brd_del", "Deleted"), makeBoard("brd_arch", "Arch", true), makeBoard("brd_ok", "Next")];
    assert.deepEqual(pickFallbackBoard(boards, "brd_del"), { id: "brd_ok", title: "Next" });
    assert.equal(pickFallbackBoard([makeBoard("brd_del", "Deleted")], "brd_del"), null);
    assert.equal(pickFallbackBoard([makeBoard("home", "Home"), makeBoard("arch", "Arch", true)], "home"), null);
  });
});

function makeOwnerDeps(
  overrides: Partial<BoardSessionDeps<MockBridge, SessionRenderer, MockSync>> = {},
): BoardSessionDeps<MockBridge, SessionRenderer, MockSync> {
  return {
    resolveSession: () =>
      Promise.resolve({ boardId: "home", isGuest: false, readOnly: false, nickname: null, guestError: null }),
    setGuestMode: noop,
    createRenderer: () => Promise.resolve({ dispose: noop }),
    createBridge: (id) => Promise.resolve(makeBridge(id)),
    loadPrefs: () => Promise.resolve(null),
    createSync: (_b, boardId, callbacks) => makeSync(boardId, callbacks),
    listBoards: () => Promise.resolve([]),
    listFolders: () => Promise.resolve([]),
    createBoard: (input) => Promise.resolve(makeBoard("brd_created", input?.title ?? "Home")),
    writeUrlBoardId: noop,
    listenPopState: () => noop,
    ...overrides,
  };
}

void describe("createBoardSessionManager lifecycle", () => {
  void it("tears down overlays, input, sync, and bridge in order while keeping renderer alive", async () => {
    const events: string[] = [];
    const renderer: SessionRenderer = { dispose: () => events.push("renderer.dispose") };
    const bridges: MockBridge[] = [];
    const syncs: MockSync[] = [];
    const urls: { id: string; replace: boolean }[] = [];

    const deps: BoardSessionDeps<MockBridge, SessionRenderer, MockSync> = {
      resolveSession: () =>
        Promise.resolve({ boardId: "home", isGuest: false, readOnly: false, nickname: null, guestError: null }),
      setGuestMode: noop,
      createRenderer: () => Promise.resolve(renderer),
      createBridge: (boardId) => {
        const b = makeBridge(boardId, (id) => events.push(`bridge.dispose:${id}`));
        bridges.push(b);
        return Promise.resolve(b);
      },
      loadPrefs: () => Promise.resolve('{"vim_mode":true}'),
      createSync: (_b, boardId, callbacks) => {
        const s = makeSync(boardId, callbacks, (ev) => events.push(ev));
        syncs.push(s);
        return s;
      },
      listBoards: () => Promise.resolve([makeBoard("home", "Home"), makeBoard("brd_2", "Second")]),
      listFolders: () => Promise.resolve([]),
      createBoard: () => Promise.resolve(makeBoard("brd_created", "Home")),
      writeUrlBoardId: (id, replace) => urls.push({ id, replace }),
      listenPopState: () => noop,
    };

    let resolveDeletedNotice!: () => void;
    const deletedNoticeFired = new Promise<void>((r) => {
      resolveDeletedNotice = r;
    });
    const mgr = createBoardSessionManager(
      deps,
      makeBaseHooks({
        onBoardReady: () => events.push("board.ready"),
        onBoardDeletedNotice: (t) => {
          events.push(`deleted.notice:${t}`);
          resolveDeletedNotice();
        },
        resetOverlays: () => events.push("reset.overlays"),
        resetInput: () => events.push("reset.input"),
      }),
    );

    await mgr.start({} as HTMLCanvasElement);
    events.length = 0;

    await mgr.switchBoard("brd_2");
    assert.deepEqual(events.slice(0, 6), [
      "reset.overlays",
      "reset.input",
      "sync.dispose:home",
      "bridge.dispose:home",
      "sync.start:brd_2",
      "board.ready",
    ]);
    assert.equal(bridges[0]?.disposed, true);
    assert.equal(syncs[0]?.disposed, true);
    assert.deepEqual(bridges[1]?.appliedPrefs, ['{"vim_mode":true}']);
    assert.deepEqual(urls, [{ id: "brd_2", replace: false }]);

    syncs[1]?.callbacks.onBoardDeleted();
    await deletedNoticeFired;
    assert.equal(mgr.getActiveBoardId(), "home");
    assert.ok(events.includes("deleted.notice:Home"));
    assert.deepEqual(urls[urls.length - 1], { id: "home", replace: true });

    mgr.destroy();
    assert.ok(events.includes("renderer.dispose"));
  });

  void it("aborts stale in-flight switch and blocks switching in guest mode", async () => {
    const disposedBridges: string[] = [];
    let resolveFirst!: (b: MockBridge) => void;
    let createCall = 0;
    const syncs: MockSync[] = [];
    const guestErrors: (string | null)[] = [];

    const mgr = createBoardSessionManager<MockBridge, SessionRenderer, MockSync>(
      {
        resolveSession: () =>
          Promise.resolve({ boardId: "home", isGuest: false, readOnly: false, nickname: null, guestError: null }),
        setGuestMode: noop,
        createRenderer: () => Promise.resolve({ dispose: noop }),
        createBridge: (id) => {
          createCall += 1;
          if (createCall === 2) {
            return new Promise<MockBridge>((r) => {
              resolveFirst = r;
            });
          }
          return Promise.resolve(makeBridge(id, (bid) => disposedBridges.push(bid)));
        },
        loadPrefs: () => Promise.resolve(null),
        createSync: (_b, boardId, callbacks) => makeSync(boardId, callbacks),
        listBoards: () => Promise.resolve([]),
        listFolders: () => Promise.resolve([]),
        createBoard: () => Promise.resolve(makeBoard("brd_created", "Home")),
        writeUrlBoardId: noop,
        listenPopState: () => noop,
      },
      makeBaseHooks(),
    );

    await mgr.start({} as HTMLCanvasElement);
    const pSlow = mgr.switchBoard("brd_slow");
    const pFast = mgr.switchBoard("brd_fast");
    await pFast;
    resolveFirst(makeBridge("brd_slow", (bid) => disposedBridges.push(bid)));
    assert.equal(await pSlow, false);
    assert.ok(disposedBridges.includes("brd_slow"));
    assert.equal(mgr.getActiveBoardId(), "brd_fast");
    mgr.destroy();

    const guestMgr = createBoardSessionManager<MockBridge, SessionRenderer, MockSync>(
      {
        resolveSession: () =>
          Promise.resolve({ boardId: "g_1", isGuest: true, readOnly: true, nickname: "Ada", guestError: null }),
        setGuestMode: noop,
        createRenderer: () => Promise.resolve({ dispose: noop }),
        createBridge: (id) => Promise.resolve(makeBridge(id)),
        loadPrefs: () => Promise.resolve(null),
        createSync: (_b, boardId, callbacks) => {
          const s = makeSync(boardId, callbacks);
          syncs.push(s);
          return s;
        },
        listBoards: () => Promise.reject(new Error("forbidden in guest")),
        listFolders: () => Promise.reject(new Error("forbidden in guest")),
        createBoard: () => Promise.reject(new Error("forbidden in guest")),
        writeUrlBoardId: noop,
        listenPopState: () => noop,
      },
      makeBaseHooks({ getToolMode: () => "hand", onSessionResolved: (b) => guestErrors.push(b.guestError) }),
    );
    await guestMgr.start({} as HTMLCanvasElement);
    assert.equal(await guestMgr.switchBoard("other"), false);
    syncs[0]?.callbacks.onBoardDeleted();
    assert.equal(guestErrors[guestErrors.length - 1], "revoked");
    guestMgr.destroy();
  });

  void it("provisions a fresh board when deleting last board home and handles offline failure without looping", async () => {
    const notices: string[] = [];
    const syncBoards: string[] = [];
    const urls: { id: string; replace: boolean }[] = [];
    let createCalls = 0;
    const mgr = createBoardSessionManager(
      makeOwnerDeps({
        createSync: (_b, boardId, callbacks) => {
          syncBoards.push(boardId);
          return makeSync(boardId, callbacks);
        },
        listBoards: () => Promise.resolve([makeBoard("home", "Home")]),
        createBoard: (input) => {
          createCalls += 1;
          return Promise.resolve(makeBoard("brd_fresh", input?.title ?? "Home"));
        },
        writeUrlBoardId: (id, replace) => urls.push({ id, replace }),
      }),
      makeBaseHooks({ onBoardDeletedNotice: (t) => notices.push(t) }),
    );
    await mgr.start({} as HTMLCanvasElement);
    await Promise.all([mgr.handleDeletedBoard("home"), mgr.handleDeletedBoard("home")]);
    assert.equal(createCalls, 1);
    assert.equal(mgr.getActiveBoardId(), "brd_fresh");
    assert.deepEqual(syncBoards, ["home", "brd_fresh"]);
    assert.deepEqual(notices, ["Home"]);
    assert.deepEqual(urls[urls.length - 1], { id: "brd_fresh", replace: true });
    mgr.destroy();

    const bridges: MockBridge[] = [];
    const syncs: MockSync[] = [];
    const offlineMgr = createBoardSessionManager(
      makeOwnerDeps({
        createBridge: (id) => {
          const b = makeBridge(id);
          bridges.push(b);
          return Promise.resolve(b);
        },
        createSync: (_b, boardId, callbacks) => {
          const s = makeSync(boardId, callbacks);
          syncs.push(s);
          return s;
        },
        listBoards: () => Promise.reject(new Error("offline")),
        createBoard: () => Promise.reject(new Error("offline")),
      }),
      makeBaseHooks(),
    );
    await offlineMgr.start({} as HTMLCanvasElement);
    await offlineMgr.handleDeletedBoard("home");
    assert.equal(offlineMgr.getActiveBoardId(), "");
    assert.equal(bridges.length, 1);
    assert.equal(bridges[0]?.disposed, true);
    assert.equal(syncs[0]?.disposed, true);
    offlineMgr.destroy();
  });

  void it("aborts handleDeletedBoard if user switched manually during listBoards and disposes bridge on loadPrefs/init errors", async () => {
    let resolveList!: (b: BoardSummary[]) => void;
    const mgr = createBoardSessionManager(
      makeOwnerDeps({
        listBoards: (opts) =>
          opts?.includeArchived
            ? Promise.resolve([])
            : new Promise<BoardSummary[]>((r) => {
                resolveList = r;
              }),
      }),
      makeBaseHooks(),
    );
    await mgr.start({} as HTMLCanvasElement);
    const delPromise = mgr.handleDeletedBoard("home");
    await mgr.switchBoard("brd_manual");
    resolveList([makeBoard("brd_fallback", "Fallback")]);
    await delPromise;
    assert.equal(mgr.getActiveBoardId(), "brd_manual");
    mgr.destroy();

    const leakedBridges: MockBridge[] = [];
    let shouldFailSync = false;
    const prefMgr = createBoardSessionManager(
      makeOwnerDeps({
        createBridge: (id) => {
          const b = makeBridge(id);
          leakedBridges.push(b);
          return Promise.resolve(b);
        },
        loadPrefs: () => Promise.reject(new Error("prefs unavailable")),
        createSync: (_b, boardId, callbacks) => {
          if (shouldFailSync) throw new Error("sync boom");
          return makeSync(boardId, callbacks);
        },
      }),
      makeBaseHooks(),
    );
    assert.equal(await prefMgr.start({} as HTMLCanvasElement), true);
    assert.equal(prefMgr.getActiveBoardId(), "home");
    shouldFailSync = true;
    assert.equal(await prefMgr.switchBoard("brd_err"), false);
    assert.equal(leakedBridges[0]?.disposed, true);
    assert.equal(leakedBridges[1]?.disposed, true);
    prefMgr.destroy();
  });

  void it("recovers bounded WebGPU device.lost events and trips breaker on repeated loss", async () => {
    const lostHooks: (((reason: string) => void) | null)[] = [];
    const disposedRenderers: number[] = [];
    const errors: string[] = [];
    let recoveredCount = 0;
    let rendererSeq = 0;

    let onNextRecovered: (() => void) | null = null;
    let onNextError: (() => void) | null = null;
    const mgr = createBoardSessionManager(
      makeOwnerDeps({
        gpuRecoveryDelayMs: () => 0,
        createRenderer: () => {
          const idx = rendererSeq++;
          return Promise.resolve({
            setOnDeviceLost: (cb) => {
              lostHooks[idx] = cb;
            },
            dispose: () => {
              disposedRenderers.push(idx);
            },
          });
        },
      }),
      makeBaseHooks({
        onRendererError: (msg) => {
          errors.push(msg);
          onNextError?.();
        },
        onRendererRecovered: () => {
          recoveredCount += 1;
          onNextRecovered?.();
        },
      }),
    );

    await mgr.start({} as HTMLCanvasElement);
    assert.equal(rendererSeq, 1);

    // 3 transient losses recover cleanly with backoff.
    for (let i = 0; i < 3; i++) {
      const recovered = new Promise<void>((resolve) => {
        onNextRecovered = resolve;
      });
      lostHooks[i]?.("instance dropped");
      await recovered;
      assert.equal(recoveredCount, i + 1);
      assert.equal(rendererSeq, i + 2);
      assert.ok(disposedRenderers.includes(i));
    }

    // 4th loss inside the 30s window trips the circuit breaker instead of looping forever.
    const tripped = new Promise<void>((resolve) => {
      onNextError = resolve;
    });
    lostHooks[3]?.("instance dropped");
    await tripped;
    assert.equal(recoveredCount, 3);
    assert.equal(rendererSeq, 4);
    assert.equal(errors.length, 1);
    assert.match(errors[0] ?? "", /repeatedly/i);
    mgr.destroy();
  });
});
