import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildVirtualStressScene, createVirtualStressSync, PERF_STRESS_BOARD_ID } from "./dev-stress-board.ts";
import type { CanvasBridge } from "./wasm/bridge.ts";

void describe("dev-stress-board (virtual ephemeral benchmark)", () => {
  void it("builds deterministic 4-zone scene with cards, media, ink, connectors, and widgets", () => {
    const hashes = ["a".repeat(64), "b".repeat(64)];
    const scene = buildVirtualStressScene(hashes);
    assert.equal(scene.texts.length, 72);
    assert.equal(scene.nodes.length, 4 + 72 + 8 + 60 + 24 + 4);
    assert.equal(scene.nodes.filter((n) => n.kind.type === "media").length, 8);
    assert.equal(scene.nodes.filter((n) => n.kind.type === "widget").length, 4);
  });

  void it("hydrates bridge in-memory without touching server and drains outbox", async () => {
    const snapshots: string[] = [];
    const splices: string[] = [];
    let drained = 0;
    let status = "";
    let updates = 0;
    const bridge = {
      receiveSyncMsg: (raw: string) => {
        snapshots.push(raw);
        return true;
      },
      drainSyncOutbox: () => {
        drained++;
        return [];
      },
      canvas: {
        applyTextSplice: (id: string) => {
          splices.push(id);
          return true;
        },
      },
    } as unknown as CanvasBridge;

    const sync = createVirtualStressSync(bridge, {
      onStatusChange: (s) => (status = s),
      onRemoteUpdate: () => updates++,
    });
    sync.start();
    for (let i = 0; i < 4; i++) await Promise.resolve();

    assert.equal(snapshots.length, 1);
    const parsed = JSON.parse(snapshots[0] ?? "{}") as { type: string; board_id: string; nodes: unknown[] };
    assert.equal(parsed.type, "snapshot");
    assert.equal(parsed.board_id, PERF_STRESS_BOARD_ID);
    assert.equal(parsed.nodes.length, 4 + 72 + 60 + 24 + 4);
    assert.equal(splices.length, 72);
    assert.equal(drained, 1);
    assert.equal(status, "online");
    assert.equal(updates, 1);
    sync.flushOutbox();
    assert.equal(drained, 2);
    sync.dispose();
  });
});
