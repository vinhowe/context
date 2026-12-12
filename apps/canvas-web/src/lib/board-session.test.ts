import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { listenPopState, pickFallbackBoard, readBoardIdFromUrl, writeBoardIdToUrl } from "./board-session.ts";
import type { BoardSummary } from "./boards-api.ts";
import {
  makeBoard,
  makeBoardSessionHarness,
  makeMockBoardBridge,
  makeMockBoardSync,
  type MockBoardBridge,
  type MockBoardSync,
} from "./test-fixtures.ts";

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

void describe("createBoardSessionManager lifecycle", () => {
  void it("tears down overlays, input, sync, and bridge in order while keeping renderer alive", async () => {
    const events: string[] = [];
    const bridges: MockBoardBridge[] = [];
    const syncs: MockBoardSync[] = [];
    const urls: { id: string; replace: boolean }[] = [];

    let resolveDeletedNotice!: () => void;
    const deletedNoticeFired = new Promise<void>((r) => {
      resolveDeletedNotice = r;
    });
    const { mgr } = makeBoardSessionHarness({
      deps: {
        createRenderer: () => Promise.resolve({ dispose: () => events.push("renderer.dispose") }),
        createBridge: (boardId) => {
          const b = makeMockBoardBridge(boardId, (id) => events.push(`bridge.dispose:${id}`));
          bridges.push(b);
          return Promise.resolve(b);
        },
        loadPrefs: () => Promise.resolve('{"vim_mode":true}'),
        createSync: (_b, boardId, callbacks) => {
          const s = makeMockBoardSync(boardId, callbacks, (ev) => events.push(ev));
          syncs.push(s);
          return s;
        },
        listBoards: () => Promise.resolve([makeBoard("home", "Home"), makeBoard("brd_2", "Second")]),
        writeUrlBoardId: (id, replace) => urls.push({ id, replace }),
      },
      hooks: {
        onBoardReady: () => events.push("board.ready"),
        onBoardDeletedNotice: (t) => {
          events.push(`deleted.notice:${t}`);
          resolveDeletedNotice();
        },
        resetOverlays: () => events.push("reset.overlays"),
        resetInput: () => events.push("reset.input"),
      },
    });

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
    let resolveFirst!: (b: MockBoardBridge) => void;
    let createCall = 0;
    const guestErrors: (string | null)[] = [];

    const { mgr } = makeBoardSessionHarness({
      deps: {
        createBridge: (id) => {
          createCall += 1;
          if (createCall === 2) {
            return new Promise<MockBoardBridge>((r) => {
              resolveFirst = r;
            });
          }
          return Promise.resolve(makeMockBoardBridge(id, (bid) => disposedBridges.push(bid)));
        },
      },
    });

    await mgr.start({} as HTMLCanvasElement);
    const pSlow = mgr.switchBoard("brd_slow");
    const pFast = mgr.switchBoard("brd_fast");
    await pFast;
    resolveFirst(makeMockBoardBridge("brd_slow", (bid) => disposedBridges.push(bid)));
    assert.equal(await pSlow, false);
    assert.ok(disposedBridges.includes("brd_slow"));
    assert.equal(mgr.getActiveBoardId(), "brd_fast");
    mgr.destroy();

    const guest = makeBoardSessionHarness({
      deps: {
        resolveSession: () =>
          Promise.resolve({ boardId: "g_1", isGuest: true, readOnly: true, nickname: "Ada", guestError: null }),
        listBoards: () => Promise.reject(new Error("forbidden in guest")),
        listFolders: () => Promise.reject(new Error("forbidden in guest")),
        createBoard: () => Promise.reject(new Error("forbidden in guest")),
      },
      hooks: { getToolMode: () => "hand", onSessionResolved: (b) => guestErrors.push(b.guestError) },
    });
    await guest.mgr.start({} as HTMLCanvasElement);
    assert.equal(await guest.mgr.switchBoard("other"), false);
    guest.syncs[0]?.callbacks.onBoardDeleted();
    assert.equal(guestErrors[guestErrors.length - 1], "revoked");
    guest.mgr.destroy();
  });

  void it("provisions a fresh board when deleting last board home and handles offline failure without looping", async () => {
    const notices: string[] = [];
    const urls: { id: string; replace: boolean }[] = [];
    let createCalls = 0;
    const { mgr, syncs } = makeBoardSessionHarness({
      deps: {
        listBoards: () => Promise.resolve([makeBoard("home", "Home")]),
        createBoard: (input) => {
          createCalls += 1;
          return Promise.resolve(makeBoard("brd_fresh", input?.title ?? "Home"));
        },
        writeUrlBoardId: (id, replace) => urls.push({ id, replace }),
      },
      hooks: { onBoardDeletedNotice: (t) => notices.push(t) },
    });
    await mgr.start({} as HTMLCanvasElement);
    await Promise.all([mgr.handleDeletedBoard("home"), mgr.handleDeletedBoard("home")]);
    assert.equal(createCalls, 1);
    assert.equal(mgr.getActiveBoardId(), "brd_fresh");
    assert.deepEqual(
      syncs.map((s) => s.boardId),
      ["home", "brd_fresh"],
    );
    assert.deepEqual(notices, ["Home"]);
    assert.deepEqual(urls[urls.length - 1], { id: "brd_fresh", replace: true });
    mgr.destroy();

    const offline = makeBoardSessionHarness({
      deps: {
        listBoards: () => Promise.reject(new Error("offline")),
        createBoard: () => Promise.reject(new Error("offline")),
      },
    });
    await offline.mgr.start({} as HTMLCanvasElement);
    await offline.mgr.handleDeletedBoard("home");
    assert.equal(offline.mgr.getActiveBoardId(), "");
    assert.equal(offline.bridges.length, 1);
    assert.equal(offline.bridges[0]?.disposed, true);
    assert.equal(offline.syncs[0]?.disposed, true);
    offline.mgr.destroy();
  });

  void it("aborts handleDeletedBoard if user switched manually during listBoards and disposes bridge on loadPrefs/init errors", async () => {
    let resolveList!: (b: BoardSummary[]) => void;
    const { mgr } = makeBoardSessionHarness({
      deps: {
        listBoards: (opts) =>
          opts?.includeArchived
            ? Promise.resolve([])
            : new Promise<BoardSummary[]>((r) => {
                resolveList = r;
              }),
      },
    });
    await mgr.start({} as HTMLCanvasElement);
    const delPromise = mgr.handleDeletedBoard("home");
    await mgr.switchBoard("brd_manual");
    resolveList([makeBoard("brd_fallback", "Fallback")]);
    await delPromise;
    assert.equal(mgr.getActiveBoardId(), "brd_manual");
    mgr.destroy();

    let shouldFailSync = false;
    const pref = makeBoardSessionHarness({
      deps: {
        loadPrefs: () => Promise.reject(new Error("prefs unavailable")),
        createSync: (_b, boardId, callbacks) => {
          if (shouldFailSync) throw new Error("sync boom");
          return makeMockBoardSync(boardId, callbacks);
        },
      },
    });
    assert.equal(await pref.mgr.start({} as HTMLCanvasElement), true);
    assert.equal(pref.mgr.getActiveBoardId(), "home");
    shouldFailSync = true;
    assert.equal(await pref.mgr.switchBoard("brd_err"), false);
    assert.equal(pref.bridges[0]?.disposed, true);
    assert.equal(pref.bridges[1]?.disposed, true);
    pref.mgr.destroy();
  });

  void it("recovers bounded WebGPU device.lost events and trips breaker on repeated loss", async () => {
    const lostHooks: (((reason: string) => void) | null)[] = [];
    const disposedRenderers: number[] = [];
    const errors: string[] = [];
    let recoveredCount = 0;
    let rendererSeq = 0;

    let onNextRecovered: (() => void) | null = null;
    let onNextError: (() => void) | null = null;
    const { mgr } = makeBoardSessionHarness({
      deps: {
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
      },
      hooks: {
        onRendererError: (msg) => {
          errors.push(msg);
          onNextError?.();
        },
        onRendererRecovered: () => {
          recoveredCount += 1;
          onNextRecovered?.();
        },
      },
    });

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
