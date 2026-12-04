import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type BoardSessionCallbacks,
  type BoardSessionDeps,
  type BoardSessionHooks,
  createBoardSessionManager,
  type SessionBridge,
  type SessionRenderer,
  type SessionSync,
} from "./board-session.ts";

const noop = (): void => undefined;

interface MockSync extends SessionSync {
  boardId: string;
  callbacks: BoardSessionCallbacks;
  disposed: boolean;
}

function makeBridge(): SessionBridge & { disposed: boolean } {
  const b = {
    disposed: false,
    canvas: { applyToolPrefsJson: noop, setReadOnly: noop, setToolMode: noop },
    dispose: () => {
      b.disposed = true;
    },
  };
  return b;
}

function makeHooks(
  overrides: Partial<BoardSessionHooks<SessionBridge, SessionRenderer, MockSync>> = {},
): BoardSessionHooks<SessionBridge, SessionRenderer, MockSync> {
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

function makeDeps(
  overrides: Partial<BoardSessionDeps<SessionBridge, SessionRenderer, MockSync>> = {},
): BoardSessionDeps<SessionBridge, SessionRenderer, MockSync> {
  return {
    resolveSession: () =>
      Promise.resolve({ boardId: "home", isGuest: false, readOnly: false, nickname: null, guestError: null }),
    setGuestMode: noop,
    createRenderer: () => Promise.resolve({ dispose: noop }),
    createBridge: () => Promise.resolve(makeBridge()),
    loadPrefs: () => Promise.resolve(null),
    createSync: (_b, boardId, callbacks) => ({
      boardId,
      callbacks,
      disposed: false,
      start: noop,
      dispose() {
        this.disposed = true;
      },
    }),
    listBoards: () => Promise.resolve([]),
    listFolders: () => Promise.resolve([]),
    createBoard: () =>
      Promise.resolve({
        id: "brd_new",
        title: "Home",
        parent_folder_id: null,
        tags: [],
        archived: false,
        server_seq: 1,
        node_count: 0,
        created_at_ms: 1,
        updated_at_ms: 1,
      }),
    writeUrlBoardId: noop,
    listenPopState: () => noop,
    ...overrides,
  };
}

void describe("BoardSessionController resilience", () => {
  void it("ignores stale sync status, remote update, and auth callbacks after board switch", async () => {
    const syncs: MockSync[] = [];
    const statuses: string[] = [];
    let remoteUpdates = 0;
    const guestErrors: (string | null)[] = [];

    const mgr = createBoardSessionManager(
      makeDeps({
        createSync: (_b, boardId, callbacks) => {
          const s: MockSync = {
            boardId,
            callbacks,
            disposed: false,
            start: noop,
            dispose() {
              this.disposed = true;
            },
          };
          syncs.push(s);
          return s;
        },
      }),
      makeHooks({
        onStatusChange: (status) => statuses.push(status),
        onRemoteUpdate: () => {
          remoteUpdates += 1;
        },
        onSessionResolved: (boot) => guestErrors.push(boot.guestError),
      }),
    );

    await mgr.start({} as HTMLCanvasElement);
    await mgr.switchBoard("brd_2");

    syncs[0]!.callbacks.onStatusChange("offline", 3);
    syncs[0]!.callbacks.onRemoteUpdate();
    syncs[0]!.callbacks.onAuthError("revoked");
    assert.deepEqual(statuses, []);
    assert.equal(remoteUpdates, 0);
    assert.equal(guestErrors.at(-1), null);

    syncs[1]!.callbacks.onStatusChange("online", 0);
    syncs[1]!.callbacks.onRemoteUpdate();
    assert.deepEqual(statuses, ["online"]);
    assert.equal(remoteUpdates, 1);
    mgr.destroy();
  });

  void it("cancels pending GPU recovery backoff cleanly on destroy without creating a replacement renderer", async () => {
    const lostHooks: ((reason: string) => void)[] = [];
    let createCalls = 0;
    let recovered = 0;

    const mgr = createBoardSessionManager(
      makeDeps({
        gpuRecoveryDelayMs: () => 10_000,
        createRenderer: () => {
          createCalls += 1;
          return Promise.resolve({
            setOnDeviceLost: (cb) => {
              if (cb) lostHooks.push(cb);
            },
            dispose: noop,
          });
        },
      }),
      makeHooks({
        onRendererRecovered: () => {
          recovered += 1;
        },
      }),
    );

    await mgr.start({} as HTMLCanvasElement);
    assert.equal(createCalls, 1);
    lostHooks[0]?.("gpu reset");
    mgr.destroy();
    await Promise.resolve();
    assert.equal(createCalls, 1);
    assert.equal(recovered, 0);
  });

  void it("tears down bridge and sync when a guest board is deleted", async () => {
    const bridge = makeBridge();
    const syncs: MockSync[] = [];
    const mgr = createBoardSessionManager(
      makeDeps({
        resolveSession: () =>
          Promise.resolve({ boardId: "g_1", isGuest: true, readOnly: true, nickname: "Guest", guestError: null }),
        createBridge: () => Promise.resolve(bridge),
        createSync: (_b, boardId, callbacks) => {
          const s: MockSync = {
            boardId,
            callbacks,
            disposed: false,
            start: noop,
            dispose() {
              this.disposed = true;
            },
          };
          syncs.push(s);
          return s;
        },
      }),
      makeHooks(),
    );

    await mgr.start({} as HTMLCanvasElement);
    await mgr.handleDeletedBoard("g_1");
    assert.equal(bridge.disposed, true);
    assert.equal(syncs[0]?.disposed, true);
    mgr.destroy();
  });
});
