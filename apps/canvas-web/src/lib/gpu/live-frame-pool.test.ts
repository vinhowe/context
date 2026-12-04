import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createLiveFrameCoordinator } from "../live-frame-controller.ts";
import { resetCanvasHostConfig, setCanvasHostConfig } from "../host-config.ts";
import {
  isAllowedLiveFrameUrl,
  LIVE_APP_FRAME_BUNDLE_ID,
  type LiveAppFrameBridge,
  type LiveAppFrameSpec,
  type LiveAppFrameStatus,
  type LiveAppFrameVideo,
  normalizeLiveFrameUrl,
  parseLiveFrameState,
  resolveLiveFrameViewport,
} from "../live-frames.ts";
import type { VisibleWidget, WidgetRuntimeCommit } from "../wasm/widget-types.ts";
import { IMAGE_STATE_TEXTURE } from "./image-shader.ts";
import { LiveFrameTexturePool } from "./live-frame-pool.ts";
import { beginColorPass } from "./webgpu-helpers.ts";
import { attachGpuErrorTelemetry } from "./webgpu-surface.ts";
import type { GpuCommandEncoderLike, GpuDeviceLike, GpuPipelineLike, GpuTextureLike } from "./webgpu-types.ts";

function makeFakeDevice() {
  const textures: (GpuTextureLike & { format: string; destroyed: boolean })[] = [];
  const writes: { texture: GpuTextureLike; bytesPerRow: number; size: [number, number] }[] = [];
  const copies: { source: unknown; texture: GpuTextureLike; size: [number, number] }[] = [];
  const device: GpuDeviceLike = {
    limits: { maxTextureDimension2D: 4096 },
    queue: {
      writeBuffer: () => undefined,
      writeTexture: (dest, _data, layout, size) => {
        writes.push({ texture: dest.texture, bytesPerRow: layout.bytesPerRow, size });
      },
      copyExternalImageToTexture: (src, dest, size) => {
        copies.push({ source: src.source, texture: dest.texture, size });
      },
      submit: () => undefined,
    },
    createShaderModule: () => ({}),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBuffer: (d) => ({ size: d.size, destroy: () => undefined }),
    createTexture: (d) => {
      const tex = {
        width: d.size[0],
        height: d.size[1],
        format: d.format,
        destroyed: false,
        createView: () => ({ tex }),
        destroy() {
          this.destroyed = true;
        },
      };
      textures.push(tex);
      return tex;
    },
    createSampler: () => ({}),
    createBindGroup: (desc) => ({ desc }),
    createCommandEncoder: () => ({
      beginRenderPass: () => ({
        setPipeline: () => undefined,
        setBindGroup: () => undefined,
        draw: () => undefined,
        end: () => undefined,
      }),
      finish: () => ({}),
    }),
    destroy: () => undefined,
  };
  const pipeline: GpuPipelineLike = { getBindGroupLayout: () => ({}) };
  return { device, pipeline, textures, writes, copies };
}

void describe("Live App Frame URL validation & state parsing", () => {
  void it("allows loopback http and https URLs while blocking dangerous or local-file schemes", () => {
    assert.equal(isAllowedLiveFrameUrl("http://localhost:5175/settings"), true);
    assert.equal(isAllowedLiveFrameUrl("http://127.0.0.1:3000"), true);
    assert.equal(isAllowedLiveFrameUrl("https://share-dev.example.test"), true);
    assert.equal(isAllowedLiveFrameUrl("http://example.com"), false);
    assert.equal(isAllowedLiveFrameUrl("file:///etc/passwd"), false);
    assert.equal(isAllowedLiveFrameUrl("javascript:alert(1)"), false);
    assert.equal(isAllowedLiveFrameUrl("app://sidebar"), false);
  });

  void it("normalizes shorthand localhost URLs and parses viewport state safely", () => {
    assert.equal(normalizeLiveFrameUrl("localhost:5175/app"), "http://localhost:5175/app");
    assert.equal(normalizeLiveFrameUrl("example.com"), "https://example.com");
    assert.equal(normalizeLiveFrameUrl("file:///tmp/a.html"), null);

    const parsed = parseLiveFrameState('{"url":"http://localhost:5175","viewport":{"width":390,"height":700}}');
    assert.deepEqual(parsed, { url: "http://localhost:5175", viewport: { width: 390, height: 700 } });
    assert.equal(parseLiveFrameState('{"url":"file:///etc/passwd"}'), null);

    // Aspect-preserving viewport derivation from node world bounds.
    assert.deepEqual(resolveLiveFrameViewport(1635.26, 873.11), { width: 1635, height: 873 });
    assert.deepEqual(resolveLiveFrameViewport(2400, 1200), { width: 1920, height: 960 });
    assert.deepEqual(resolveLiveFrameViewport(1000, 2000), { width: 720, height: 1440 });
  });
});

function makeFakeLiveBridge() {
  let syncedSpecs: readonly LiveAppFrameSpec[] = [];
  const hooks: {
    video?: ((frame: LiveAppFrameVideo) => void) | undefined;
    status?: ((status: LiveAppFrameStatus) => void) | undefined;
  } = {};
  let disposedAll = false;
  const bridge: LiveAppFrameBridge = {
    syncFrames: (specs) => {
      syncedSpecs = specs;
    },
    onFrameVideo: (cb) => {
      hooks.video = cb;
      return () => {
        hooks.video = undefined;
      };
    },
    onFrameStatus: (cb) => {
      hooks.status = cb;
      return () => {
        hooks.status = undefined;
      };
    },
    sendInput: () => undefined,
    reload: () => undefined,
    captureSnapshot: () => Promise.resolve("data:image/png;base64,AAAA"),
    inspectDesign: () => Promise.resolve(null),
    disposeAll: () => {
      disposedAll = true;
    },
  };
  return {
    bridge,
    hooks,
    get syncedSpecs() {
      return syncedSpecs;
    },
    get disposedAll() {
      return disposedAll;
    },
  };
}

void describe("LiveFrameTexturePool & coordinator lifecycle", () => {
  void it("syncs app.frame widgets to host bridge, computes deep-zoom slices, and forwards VideoFrames", () => {
    const fake = makeFakeLiveBridge();
    setCanvasHostConfig({ liveFrames: fake.bridge });

    try {
      const uploaded: { id: string; seq: number; uvRect?: unknown }[] = [];
      const evicted: string[] = [];
      const commits: WidgetRuntimeCommit[] = [];
      let lastStatuses: ReadonlyMap<string, LiveAppFrameStatus> = new Map();
      const coord = createLiveFrameCoordinator({
        getRenderer: () =>
          ({
            backend: "webgpu",
            render: () => undefined,
            dispose: () => undefined,
            uploadLiveVideoFrame: (id, _vf, seq, uvRect) => uploaded.push({ id, seq, ...(uvRect ? { uvRect } : {}) }),
            evictLiveFrame: (id) => evicted.push(id),
            retainLiveFrames: () => undefined,
          }) as const,
        getViewportSize: () => ({ width: 1440, height: 900 }),
        updateWidgetRuntime: (c) => {
          commits.push(c);
          return true;
        },
        onStatusChange: (s) => {
          lastStatuses = s;
        },
        onCommitUi: () => undefined,
      });

      const widget: VisibleWidget = {
        node_id: "w-live-1",
        bundle_id: LIVE_APP_FRAME_BUNDLE_ID,
        title: "Dev Server",
        html: null,
        state_json: '{"url":"http://localhost:5175","viewport":{"width":390,"height":700}}',
        snapshot_data_url: null,
        summary: null,
        error_message: null,
        screen_x: 0,
        screen_y: 0,
        screen_width: 390,
        screen_height: 700,
        rotation_rad: 0,
        zoom: 1,
        is_selected: false,
        is_interacting: false,
      };
      coord.syncWidgets([widget], null, true, false);
      assert.equal(fake.syncedSpecs.length, 1);
      assert.equal(fake.syncedSpecs[0]!.url, "http://localhost:5175");
      assert.equal(fake.syncedSpecs[0]!.zoomFactor, 1);

      // Zooming while cameraMoving=true freezes rasterScale to avoid mid-gesture offscreen window resizes.
      const zoomedWidget = { ...widget, zoom: 2.2, screen_width: 390 * 2.2, screen_height: 700 * 2.2 };
      coord.syncWidgets([zoomedWidget], null, true, true);
      assert.equal(fake.syncedSpecs[0]!.zoomFactor, 1);

      // Once the camera settles (cameraMoving=false), zoomFactor steps cleanly to the 2x bucket.
      coord.syncWidgets([zoomedWidget], null, true, false);
      assert.equal(fake.syncedSpecs[0]!.zoomFactor, 2);

      // Deep 8x zoom on a 1280x800 desktop frame emits a viewport-clipped slice with full 8x rasterScale.
      // Even if legacy state_json.viewport holds stale 390x700 dims, node world bounds (1280x800) win.
      const bigWidget: VisibleWidget = {
        ...widget,
        node_id: "w-live-big",
        state_json: '{"url":"http://localhost:5175","viewport":{"width":390,"height":700}}',
        screen_x: 720 - 1280 * 4,
        screen_y: 450 - 800 * 4,
        screen_width: 1280 * 8,
        screen_height: 800 * 8,
        zoom: 8,
      };
      coord.syncWidgets([bigWidget], null, true, false);
      assert.equal(fake.syncedSpecs[0]!.width, 1280);
      assert.equal(fake.syncedSpecs[0]!.height, 800);
      const bigSlice = fake.syncedSpecs[0]!.slice!;
      assert.equal(bigSlice.rasterScale, 8);
      assert.ok(bigSlice.cropW < 1280);
      assert.ok(bigSlice.uvRect.u0 > 0.3);

      const clippedUv = { u0: 0.4, v0: 0.4, u1: 0.6, v1: 0.6 };
      const fakeVideo = { close: () => undefined } as unknown as VideoFrame;
      fake.hooks.video!({ frameId: "w-live-big", videoFrame: fakeVideo, seq: 1, uvRect: clippedUv });
      assert.deepEqual(uploaded, [{ id: "w-live-big", seq: 1, uvRect: clippedUv }]);

      fake.hooks.status!({ frameId: "w-live-1", url: "http://localhost:5175", phase: "live", title: "App" });
      assert.equal(lastStatuses.get("w-live-1")!.phase, "live");

      fake.hooks.status!({
        frameId: "w-live-1",
        url: "http://localhost:5175",
        phase: "offline",
        error: "ERR_CONNECTION_REFUSED",
      });
      assert.deepEqual(evicted, ["w-live-1"]);

      coord.dispose();
      assert.equal(fake.disposedAll, true);
      assert.equal(commits.length, 0);
    } finally {
      resetCanvasHostConfig();
    }
  });

  void it("uploads VideoFrames via copyExternalImageToTexture, closes them, retains/evicts, and tracks telemetry stats", () => {
    const { device, pipeline, textures, copies } = makeFakeDevice();
    const pool = new LiveFrameTexturePool({ device, pipeline, sampler: {}, maxDim: 4096 });
    let dirty = 0;
    pool.setOnDirty(() => {
      dirty += 1;
    });
    let closed = 0;
    const fakeFrame = {
      displayWidth: 320,
      displayHeight: 200,
      codedWidth: 320,
      codedHeight: 200,
      close() {
        closed += 1;
      },
    } as unknown as VideoFrame;

    assert.equal(pool.uploadVideoFrame("vf1", fakeFrame, 2), true);
    assert.equal(closed, 1);
    assert.equal(copies.length, 1);
    assert.equal(dirty, 1);
    assert.equal(textures[0]?.format, "rgba8unorm");
    assert.equal(pool.resolve("vf1")?.state, IMAGE_STATE_TEXTURE);
    assert.equal(pool.resolve("vf1")?.uvRect, undefined);

    // Clipped VideoFrame uploads keep the full-frame base texture intact and serve detail only when covered.
    const clipped = { u0: 0.25, v0: 0.25, u1: 0.75, v1: 0.75 };
    assert.equal(pool.uploadVideoFrame("vf1", fakeFrame, 3, clipped), true);
    assert.equal(textures[0].destroyed, false);
    assert.equal(textures.length, 2);
    assert.deepEqual(pool.resolve("vf1", { u0: 0.3, v0: 0.3, u1: 0.7, v1: 0.7 })?.uvRect, clipped);
    // Zooming out past the detail slice falls back instantaneously to the full-frame base (no edge smearing).
    const zoomedOutSlot = pool.resolve("vf1", { u0: 0, v0: 0, u1: 1, v1: 1 });
    assert.ok(zoomedOutSlot);
    assert.equal(zoomedOutSlot.state, IMAGE_STATE_TEXTURE);
    assert.equal(zoomedOutSlot.uvRect, undefined);
    assert.deepEqual(pool.stats(), {
      activeCount: 1,
      videoUploads: 2,
      failedUploads: 0,
      lastUploadError: null,
    });

    // Returning to a full-frame paint destroys the temporary detail slice texture and updates base.
    assert.equal(pool.uploadVideoFrame("vf1", fakeFrame, 4), true);
    assert.equal(textures[1]?.destroyed, true);
    assert.equal(pool.resolve("vf1", { u0: 0, v0: 0, u1: 1, v1: 1 })?.uvRect, undefined);

    // Stale VideoFrame is closed and dropped without copying.
    assert.equal(pool.uploadVideoFrame("vf1", fakeFrame, 1), false);
    assert.equal(closed, 4);
    assert.equal(copies.length, 3);

    // Failed copy records both failedUploads count and lastUploadError reason.
    device.queue.copyExternalImageToTexture = () => {
      throw new Error("detached VideoFrame");
    };
    assert.equal(pool.uploadVideoFrame("vf1", fakeFrame, 5), false);
    assert.equal(pool.stats().failedUploads, 1);
    assert.equal(pool.stats().lastUploadError, "detached VideoFrame");

    // Retain only empty set destroys evicted textures.
    pool.retainOnly(new Set());
    assert.equal(textures[0].destroyed, true);
    assert.equal(pool.resolve("vf1"), null);
    pool.dispose();
  });

  void it("attachGpuErrorTelemetry ignores intentional device.destroy() while recording genuine loss", async () => {
    const destroyed = attachGpuErrorTelemetry({
      lost: Promise.resolve({ reason: "destroyed", message: "Device was destroyed" }),
    } as unknown as GpuDeviceLike);
    const crashed = attachGpuErrorTelemetry({
      lost: Promise.resolve({ reason: "unknown", message: "GPU reset" }),
    } as unknown as GpuDeviceLike);
    await Promise.resolve();
    assert.equal(destroyed.deviceLostReason, null);
    assert.equal(crashed.deviceLostReason, "GPU reset");
  });

  void it("beginColorPass clears transparent overlay passes with alpha=0 and main passes with alpha=1", () => {
    const descs: Record<string, unknown>[] = [];
    const encoder: GpuCommandEncoderLike = {
      beginRenderPass: (desc) => {
        descs.push(desc as Record<string, unknown>);
        return {
          setPipeline: () => undefined,
          setBindGroup: () => undefined,
          draw: () => undefined,
          end: () => undefined,
        };
      },
      finish: () => ({}),
    };
    beginColorPass(encoder, {}, "clear");
    beginColorPass(encoder, {}, "clear", true);
    const mainAtt = (descs[0]!.colorAttachments as { clearValue?: { a: number } }[])[0];
    const overlayAtt = (descs[1]!.colorAttachments as { clearValue?: { a: number } }[])[0];
    assert.equal(mainAtt?.clearValue?.a, 1);
    assert.deepEqual(overlayAtt?.clearValue, { r: 0, g: 0, b: 0, a: 0 });
  });

  void it("preserves prior live texture and destroys newly allocated texture when resize upload or bindGroup throws", () => {
    const { device, pipeline, textures } = makeFakeDevice();
    const pool = new LiveFrameTexturePool({ device, pipeline, sampler: {}, maxDim: 4096 });
    const makeFrame = (w: number, h: number) =>
      ({
        displayWidth: w,
        displayHeight: h,
        codedWidth: w,
        codedHeight: h,
        close: () => undefined,
      }) as unknown as VideoFrame;

    // 1. First-frame failure must not leak an empty entry or an unowned GPU texture.
    device.queue.copyExternalImageToTexture = () => {
      throw new Error("copy boom");
    };
    assert.equal(pool.uploadVideoFrame("vf-new", makeFrame(320, 200), 1), false);
    assert.equal(pool.stats().activeCount, 0);
    assert.equal(textures.length, 1);
    assert.equal(textures[0]?.destroyed, true);

    // 2. Establish a valid base texture, then fail on a resized upload:
    //    the replacement texture must be destroyed and the existing base texture must stay intact.
    device.queue.copyExternalImageToTexture = () => undefined;
    assert.equal(pool.uploadVideoFrame("vf-keep", makeFrame(320, 200), 1), true);
    const baseTex = textures[1]!;
    assert.equal(baseTex.destroyed, false);

    device.queue.copyExternalImageToTexture = () => {
      throw new Error("resize copy failed");
    };
    assert.equal(pool.uploadVideoFrame("vf-keep", makeFrame(640, 400), 2), false);
    assert.equal(textures[2]?.destroyed, true);
    assert.equal(baseTex.destroyed, false);
    assert.equal(pool.resolve("vf-keep")?.liveTexture, baseTex);

    // 3. Failure in createBindGroup destroys the newly created texture without corrupting baseTex.
    device.queue.copyExternalImageToTexture = () => undefined;
    device.createBindGroup = () => {
      throw new Error("bindGroup failed");
    };
    assert.equal(pool.uploadVideoFrame("vf-keep", makeFrame(800, 500), 3), false);
    assert.equal(textures[3]?.destroyed, true);
    assert.equal(baseTex.destroyed, false);
    pool.dispose();
  });

  void it("closes VideoFrames if renderer upload throws and prunes stale frame statuses when widgets disappear", () => {
    const fake = makeFakeLiveBridge();
    fake.bridge.captureSnapshot = () => Promise.reject(new Error("ipc gone"));
    setCanvasHostConfig({ liveFrames: fake.bridge });
    try {
      let closed = 0;
      let latestStatuses: ReadonlyMap<string, LiveAppFrameStatus> = new Map();
      const coord = createLiveFrameCoordinator({
        getRenderer: () =>
          ({
            backend: "webgpu",
            render: () => undefined,
            dispose: () => undefined,
            uploadLiveVideoFrame: () => {
              throw new Error("device lost mid-upload");
            },
            retainLiveFrames: () => undefined,
          }) as const,
        updateWidgetRuntime: () => true,
        onStatusChange: (s) => {
          latestStatuses = s;
        },
        onCommitUi: () => undefined,
      });

      const widget: VisibleWidget = {
        node_id: "w-gone",
        bundle_id: LIVE_APP_FRAME_BUNDLE_ID,
        title: "App",
        html: null,
        state_json: '{"url":"http://localhost:5175"}',
        snapshot_data_url: null,
        summary: null,
        error_message: null,
        screen_x: 0,
        screen_y: 0,
        screen_width: 400,
        screen_height: 300,
        rotation_rad: 0,
        zoom: 1,
        is_selected: false,
        is_interacting: false,
      };
      coord.syncWidgets([widget], null, true, false);
      fake.hooks.status!({ frameId: "w-gone", url: "http://localhost:5175", phase: "live" });
      assert.equal(latestStatuses.has("w-gone"), true);

      const vf = {
        close: () => {
          closed += 1;
        },
      } as unknown as VideoFrame;
      assert.doesNotThrow(() => fake.hooks.video!({ frameId: "w-gone", videoFrame: vf, seq: 1 }));
      assert.equal(closed, 1);

      coord.syncWidgets([], null, true, false);
      assert.equal(latestStatuses.has("w-gone"), false);
      coord.dispose();
    } finally {
      resetCanvasHostConfig();
    }
  });
});
