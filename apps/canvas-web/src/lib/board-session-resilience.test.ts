import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { makeBoardSessionHarness, makeMockBoardBridge } from "./test-fixtures.ts";

void describe("BoardSessionController resilience", () => {
  void it("ignores stale sync status, remote update, and auth callbacks after board switch", async () => {
    const statuses: string[] = [];
    let remoteUpdates = 0;
    const guestErrors: (string | null)[] = [];

    const { mgr, syncs } = makeBoardSessionHarness({
      hooks: {
        onStatusChange: (status) => statuses.push(status),
        onRemoteUpdate: () => {
          remoteUpdates += 1;
        },
        onSessionResolved: (boot) => guestErrors.push(boot.guestError),
      },
    });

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

    const { mgr } = makeBoardSessionHarness({
      deps: {
        gpuRecoveryDelayMs: () => 10_000,
        createRenderer: () => {
          createCalls += 1;
          return Promise.resolve({
            setOnDeviceLost: (cb) => {
              if (cb) lostHooks.push(cb);
            },
            dispose: () => undefined,
          });
        },
      },
      hooks: {
        onRendererRecovered: () => {
          recovered += 1;
        },
      },
    });

    await mgr.start({} as HTMLCanvasElement);
    assert.equal(createCalls, 1);
    lostHooks[0]?.("gpu reset");
    mgr.destroy();
    await Promise.resolve();
    assert.equal(createCalls, 1);
    assert.equal(recovered, 0);
  });

  void it("tears down bridge and sync when a guest board is deleted", async () => {
    const bridge = makeMockBoardBridge("g_1");
    const { mgr, syncs } = makeBoardSessionHarness({
      deps: {
        resolveSession: () =>
          Promise.resolve({ boardId: "g_1", isGuest: true, readOnly: true, nickname: "Guest", guestError: null }),
        createBridge: () => Promise.resolve(bridge),
      },
    });

    await mgr.start({} as HTMLCanvasElement);
    await mgr.handleDeletedBoard("g_1");
    assert.equal(bridge.disposed, true);
    assert.equal(syncs[0]?.disposed, true);
    mgr.destroy();
  });
});
