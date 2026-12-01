import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CanvasFrameProfiler, createCameraProjectionScheduler } from "./canvas-perf.ts";
import type { CanvasOverlaySnapshot } from "./canvas-projection.ts";
import { computeMipLevelCount, GpuMipmapGenerator } from "./gpu/mipmap.ts";
import type { GpuDeviceLike } from "./gpu/webgpu-types.ts";
import { EMPTY_SELECTION_OVERLAY } from "./wasm/types.ts";

const EMPTY_VIEW: CanvasOverlaySnapshot = {
  remotePeers: [],
  visibleSections: [],
  visibleConnectors: [],
  selectionOverlay: EMPTY_SELECTION_OVERLAY,
  editSession: null,
  semanticNodes: [],
};

void describe("Desktop pan/zoom perf: frame profiler, camera projection scheduler & GPU mipmaps", () => {
  void it("tracks ring-buffer frame-phase percentiles and slow-frame counts cleanly", () => {
    const prof = new CanvasFrameProfiler();
    const gaps = [8, 8, 8.5, 9, 12, 20];
    let t = 1000;
    for (const g of gaps) {
      t += g;
      prof.record({ nowMs: t, wasmPrepMs: 1.5, gpuRenderMs: 2.0, cpuMs: 3.5 });
    }
    const s = prof.summary();
    assert.equal(s.frames, 6);
    assert.equal(s.over10ms, 2);
    assert.equal(s.over16ms, 1);
    assert.equal(s.maxFrameMs, 20);
    assert.equal(s.avgWasmPrepMs, 1.5);
    assert.equal(s.avgGpuRenderMs, 2);
    prof.reset();
    assert.equal(prof.summary().frames, 0);
  });

  void it("skips inactive WASM JSON overlay refreshes during active pan/zoom and flushes once on settle", async () => {
    let zoom = 1.0;
    let zoomUpdates = 0;
    let fullRefreshes = 0;
    let editReads = 0;
    let view = EMPTY_VIEW;
    const bridge = {
      canvas: { cameraZoom: () => zoom },
      readActiveEditSession: () => {
        editReads++;
        return null;
      },
      readVisibleSections: () => [],
      readVisibleConnectors: () => [],
      readSelectionOverlay: () => ({ ...EMPTY_VIEW.selectionOverlay, hover_cursor: "grab" }),
    } as never;

    const sched = createCameraProjectionScheduler({
      getBridge: () => bridge,
      getCanvasEl: () => ({ clientWidth: 1000, clientHeight: 800 }) as HTMLCanvasElement,
      getView: () => view,
      setView: (next) => (view = next),
      setZoomPercent: () => zoomUpdates++,
      getEditState: () => ({
        isEditingAny: false,
        editingSectionId: null,
        editingConnectorId: null,
        hasActiveWidget: false,
      }),
      refreshWidgets: () => undefined,
      refreshFullOverlay: () => fullRefreshes++,
    });

    // Rapid 120Hz zoom burst at rest: zero full overlay refreshes, throttled zoom HUD
    for (let i = 0; i < 10; i++) {
      zoom = 1.0 + i * 0.1;
      sched.onCameraMoved();
    }
    assert.equal(fullRefreshes, 0);
    assert.equal(editReads, 0);
    assert.equal(zoomUpdates, 1);

    // Wait for 120ms settle debounce -> flushes exact final zoom & 1 overlay refresh
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(fullRefreshes, 1);
    assert.equal(zoomUpdates, 2);

    // Hover updates view only when cursor changes
    const prevView = view;
    sched.onHoverChanged();
    assert.notEqual(view, prevView);
    const updatedView = view;
    sched.onHoverChanged();
    assert.equal(view, updatedView);
    sched.dispose();
  });

  void it("computes full mipmap counts and encodes mipLevelCount - 1 GPU downsample passes", () => {
    assert.equal(computeMipLevelCount(1, 1), 1);
    assert.equal(computeMipLevelCount(3072, 1728), 12);
    assert.equal(computeMipLevelCount(512, 256), 10);

    let drawCalls = 0;
    let submits = 0;
    const views: ({ baseMipLevel?: number; mipLevelCount?: number } | undefined)[] = [];
    const device = {
      queue: {
        writeBuffer: () => undefined,
        writeTexture: () => undefined,
        copyExternalImageToTexture: () => undefined,
        submit: () => submits++,
      },
      createShaderModule: () => ({}),
      createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
      createBuffer: (d: { size: number }) => ({ size: d.size, destroy: () => undefined }),
      createTexture: (d: { size: [number, number] }) => ({
        width: d.size[0],
        height: d.size[1],
        createView: () => ({}),
        destroy: () => undefined,
      }),
      createSampler: () => ({}),
      createBindGroup: (d: unknown) => d,
      createCommandEncoder: () => ({
        beginRenderPass: () => ({
          setPipeline: () => undefined,
          setBindGroup: () => undefined,
          draw: () => drawCalls++,
          end: () => undefined,
        }),
        finish: () => ({}),
      }),
      destroy: () => undefined,
    } as unknown as GpuDeviceLike;

    const tex = {
      width: 64,
      height: 64,
      createView: (d?: { baseMipLevel?: number; mipLevelCount?: number }) => {
        views.push(d);
        return {};
      },
      destroy: () => undefined,
    };

    const gen = new GpuMipmapGenerator(device);
    const levels = computeMipLevelCount(64, 64);
    assert.equal(levels, 7);
    gen.generate(tex, "rgba16float", levels);
    assert.equal(drawCalls, 6);
    assert.equal(submits, 1);
    assert.deepEqual(views[0], { baseMipLevel: 0, mipLevelCount: 1 });
    assert.deepEqual(views[1], { baseMipLevel: 1, mipLevelCount: 1 });
  });
});
