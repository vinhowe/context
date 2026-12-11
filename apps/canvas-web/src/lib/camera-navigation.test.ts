import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type CameraStorageLike,
  createBoardCameraNavigator,
  loadSavedBoardCamera,
  saveBoardCamera,
} from "./camera-navigation.ts";
import type { CanvasBridge } from "./wasm/bridge.ts";

function createMemoryStorage(): CameraStorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

function createFakeBridge(initialNodes = 0) {
  let nodeCount = initialNodes;
  let camera = { originX: 0, originY: 0, zoom: 1 };
  const calls: { op: string; args: Record<string, unknown> }[] = [];
  const canvas = {
    cameraOriginX: () => camera.originX,
    cameraOriginY: () => camera.originY,
    cameraZoom: () => camera.zoom,
    callJson: (reqJson: string) => {
      const req = JSON.parse(reqJson) as Record<string, unknown>;
      const op = typeof req.op === "string" ? req.op : "";
      calls.push({ op, args: req });
      if (op === "node_count") return JSON.stringify(nodeCount);
      if (op === "set_camera") {
        camera = { originX: Number(req.origin_x), originY: Number(req.origin_y), zoom: Number(req.zoom) };
        return "true";
      }
      if (op === "fit_to_content") {
        camera = { originX: 40_000, originY: 16_000, zoom: 0.05 };
        return "true";
      }
      return "null";
    },
  };
  return {
    bridge: { canvas } as unknown as CanvasBridge,
    setNodeCount: (n: number) => (nodeCount = n),
    setRawCamera: (next: { originX: number; originY: number; zoom: number }) => (camera = next),
    getCamera: () => camera,
    calls,
  };
}

void describe("camera-navigation: per-board camera persistence and first-open auto-fit", () => {
  void it("auto-fits once when a first-open board hydrates its initial content", () => {
    const storage = createMemoryStorage();
    const fake = createFakeBridge(0);
    let restoredCount = 0;
    const nav = createBoardCameraNavigator({
      getBridge: () => fake.bridge,
      getViewportSize: () => ({ width: 1400, height: 900 }),
      onCameraRestored: () => {
        restoredCount += 1;
      },
      storage,
    });

    nav.onBoardActivated("brd_research");
    assert.equal(restoredCount, 0);
    assert.equal(
      fake.calls.some((c) => c.op === "fit_to_content"),
      false,
    );

    // Remote snapshot arrives with 26k nodes -> fits once and persists.
    fake.setNodeCount(26_767);
    nav.onContentHydrated();
    assert.equal(restoredCount, 1);
    assert.deepEqual(fake.getCamera(), { originX: 40_000, originY: 16_000, zoom: 0.05 });

    // Subsequent remote updates do not re-fit.
    fake.setRawCamera({ originX: 1200, originY: 800, zoom: 0.75 });
    nav.onContentHydrated();
    assert.equal(restoredCount, 1);
    assert.deepEqual(fake.getCamera(), { originX: 1200, originY: 800, zoom: 0.75 });
  });

  void it("restores a saved camera on reopen instead of auto-fitting", () => {
    const storage = createMemoryStorage();
    saveBoardCamera("brd_research", { originX: 9000, originY: 4500, zoom: 0.42 }, storage, 100);
    const fake = createFakeBridge(500);
    let restoredCount = 0;
    const nav = createBoardCameraNavigator({
      getBridge: () => fake.bridge,
      getViewportSize: () => ({ width: 1400, height: 900 }),
      onCameraRestored: () => {
        restoredCount += 1;
      },
      storage,
    });

    nav.onBoardActivated("brd_research");
    assert.equal(restoredCount, 1);
    assert.deepEqual(fake.getCamera(), { originX: 9000, originY: 4500, zoom: 0.42 });
    assert.equal(
      fake.calls.some((c) => c.op === "fit_to_content"),
      false,
    );
  });

  void it("cancels pending auto-fit if the user moves the camera before sync arrives", () => {
    const storage = createMemoryStorage();
    const fake = createFakeBridge(0);
    const nav = createBoardCameraNavigator({
      getBridge: () => fake.bridge,
      getViewportSize: () => ({ width: 1400, height: 900 }),
      onCameraRestored: () => undefined,
      storage,
    });

    nav.onBoardActivated("brd_slow");
    fake.setRawCamera({ originX: 300, originY: 200, zoom: 1.2 });
    nav.onUserCameraMoved();
    fake.setNodeCount(100);
    nav.onContentHydrated();

    assert.equal(
      fake.calls.some((c) => c.op === "fit_to_content"),
      false,
    );
    assert.deepEqual(fake.getCamera(), { originX: 300, originY: 200, zoom: 1.2 });
  });

  void it("bounds stored board cameras with LRU eviction", () => {
    const storage = createMemoryStorage();
    for (let i = 0; i < 70; i++) {
      saveBoardCamera(`brd_${i}`, { originX: i * 10, originY: i * 20, zoom: 1 }, storage, i + 1);
    }
    assert.equal(loadSavedBoardCamera("brd_0", storage), null);
    assert.equal(loadSavedBoardCamera("brd_69", storage)?.originX, 690);
  });
});
