import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createLiveFrameCoordinator } from "../live-frame-controller.ts";
import { resetCanvasHostConfig, setCanvasHostConfig } from "../host-config.ts";
import {
  isAllowedLiveFrameUrl,
  LIVE_APP_FRAME_BUNDLE_ID,
  type LiveAppFrameBitmap,
  type LiveAppFrameBridge,
  type LiveAppFrameSpec,
  type LiveAppFrameStatus,
  normalizeLiveFrameUrl,
  parseLiveFrameState,
} from "../live-frames.ts";
import type { VisibleWidget, WidgetRuntimeCommit } from "../wasm/widget-types.ts";
import { IMAGE_STATE_TEXTURE } from "./image-shader.ts";
import { LiveFrameTexturePool } from "./live-frame-pool.ts";
import { beginColorPass } from "./webgpu-helpers.ts";
import { attachGpuErrorTelemetry } from "./webgpu-surface.ts";
import type { GpuCommandEncoderLike, GpuDeviceLike, GpuPipelineLike, GpuTextureLike } from "./webgpu-types.ts";

function makeFakeDevice() {
  const textures: Array<GpuTextureLike & { format: string; destroyed: boolean }> = [];
  const writes: Array<{ texture: GpuTextureLike; bytesPerRow: number; size: [number, number] }> = [];
  const copies: Array<{ source: unknown; texture: GpuTextureLike; size: [number, number] }> = [];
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
  });
});

void describe("LiveFrameTexturePool & coordinator lifecycle", () => {
  void it("uploads BGRA frames directly into bgra8unorm textures, rejects stale seqs, and cleans up", () => {
    const { device, pipeline, textures, writes } = makeFakeDevice();
    const pool = new LiveFrameTexturePool({ device, pipeline, sampler: {}, maxDim: 4096 });
    let dirty = 0;
    pool.setOnDirty(() => {
      dirty += 1;
    });

    const bgra = new Uint8Array(4 * 2 * 4);
    assert.equal(pool.uploadFrame({ frameId: "f1", width: 4, height: 2, bgra, seq: 2 }), true);
    assert.equal(textures.length, 1);
    assert.equal(textures[0]?.format, "bgra8unorm");
    assert.equal(writes.length, 1);
    assert.equal(dirty, 1);

    // Out-of-order stale frame is dropped.
    assert.equal(pool.uploadFrame({ frameId: "f1", width: 4, height: 2, bgra, seq: 1 }), false);
    assert.equal(writes.length, 1);

    // Resolving returns a live textured slot.
    const slot = pool.resolve("f1");
    assert.ok(slot);
    assert.equal(slot.state, IMAGE_STATE_TEXTURE);

    // Retain only empty set destroys evicted textures.
    pool.retainOnly(new Set());
    assert.equal(textures[0]?.destroyed, true);
    assert.equal(pool.resolve("f1"), null);
    pool.dispose();
  });

  void it("syncs app.frame widgets to host bridge and forwards painted frames to renderer", () => {
    let syncedSpecs: readonly LiveAppFrameSpec[] = [];
    const hooks: {
      paint?: ((frame: LiveAppFrameBitmap) => void) | undefined;
      status?: ((status: LiveAppFrameStatus) => void) | undefined;
    } = {};
    let disposedAll = false;

    const fakeBridge: LiveAppFrameBridge = {
      syncFrames: (specs) => {
        syncedSpecs = specs;
      },
      onFramePaint: (cb) => {
        hooks.paint = cb;
        return () => {
          hooks.paint = undefined;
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
    setCanvasHostConfig({ liveFrames: fakeBridge });

    try {
      const uploaded: LiveAppFrameBitmap[] = [];
      const evicted: string[] = [];
      const commits: WidgetRuntimeCommit[] = [];
      let lastStatuses: ReadonlyMap<string, LiveAppFrameStatus> = new Map();
      const coord = createLiveFrameCoordinator({
        getRenderer: () =>
          ({
            backend: "webgpu",
            render: () => undefined,
            dispose: () => undefined,
            uploadLiveFrame: (f) => uploaded.push(f),
            evictLiveFrame: (id) => evicted.push(id),
            retainLiveFrames: () => undefined,
          }) as const,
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
      coord.syncWidgets([widget], null, true);
      assert.equal(syncedSpecs.length, 1);
      assert.equal(syncedSpecs[0]?.url, "http://localhost:5175");

      const frame: LiveAppFrameBitmap = { frameId: "w-live-1", width: 2, height: 2, bgra: new Uint8Array(16), seq: 1 };
      hooks.paint?.(frame);
      assert.equal(uploaded.length, 1);

      hooks.status?.({ frameId: "w-live-1", url: "http://localhost:5175", phase: "live", title: "App" });
      assert.equal(lastStatuses.get("w-live-1")?.phase, "live");

      hooks.status?.({
        frameId: "w-live-1",
        url: "http://localhost:5175",
        phase: "offline",
        error: "ERR_CONNECTION_REFUSED",
      });
      assert.deepEqual(evicted, ["w-live-1"]);

      coord.dispose();
      assert.equal(disposedAll, true);
      assert.equal(commits.length, 0);
    } finally {
      resetCanvasHostConfig();
    }
  });

  void it("uploads VideoFrames via copyExternalImageToTexture, closes them, and tracks telemetry stats", () => {
    const { device, pipeline, textures, copies } = makeFakeDevice();
    const pool = new LiveFrameTexturePool({ device, pipeline, sampler: {}, maxDim: 4096 });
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
    assert.equal(textures[0]?.format, "rgba8unorm");
    assert.deepEqual(pool.stats(), {
      activeCount: 1,
      videoUploads: 1,
      bitmapUploads: 0,
      failedUploads: 0,
      lastUploadError: null,
    });

    // Stale VideoFrame is closed and dropped without copying.
    assert.equal(pool.uploadVideoFrame("vf1", fakeFrame, 1), false);
    assert.equal(closed, 2);
    assert.equal(copies.length, 1);

    // Failed copy records both failedUploads count and lastUploadError reason.
    device.queue.copyExternalImageToTexture = () => {
      throw new Error("detached VideoFrame");
    };
    assert.equal(pool.uploadVideoFrame("vf1", fakeFrame, 3), false);
    assert.equal(pool.stats().failedUploads, 1);
    assert.equal(pool.stats().lastUploadError, "detached VideoFrame");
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
    const descs: Array<Record<string, unknown>> = [];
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
    const mainAtt = (descs[0]?.colorAttachments as Array<{ clearValue?: { a: number } }>)[0];
    const overlayAtt = (descs[1]?.colorAttachments as Array<{ clearValue?: { a: number } }>)[0];
    assert.equal(mainAtt?.clearValue?.a, 1);
    assert.deepEqual(overlayAtt?.clearValue, { r: 0, g: 0, b: 0, a: 0 });
  });
});
