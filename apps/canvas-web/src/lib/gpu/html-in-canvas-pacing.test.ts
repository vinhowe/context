import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ImageAssetDescriptor } from "../wasm/types.ts";
import { type DrawableCanvasLike, HtmlInCanvasPool } from "./html-in-canvas.ts";
import type { GpuDeviceLike, GpuPipelineLike } from "./webgpu-types.ts";

function makeCanvas() {
  const listeners = new Map<string, ((ev: Event) => void)[]>();
  let paintRequests = 0;
  const base = {
    content: "fallback",
    setAttribute: () => undefined,
    addEventListener(type: string, fn: (ev: Event) => void) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      const list = listeners.get(type);
      if (list)
        listeners.set(
          type,
          list.filter((f) => f !== fn),
        );
    },
    requestPaint: () => {
      paintRequests += 1;
    },
    getElementImageDefaultSize: () => ({ width: 400, height: 300 }),
  };
  return {
    canvas: base as unknown as DrawableCanvasLike,
    getPaintRequests: () => paintRequests,
    dispatchPaint: (changedElements?: Element[]) => {
      const ev = { type: "paint", ...(changedElements ? { changedElements } : {}) } as Event;
      for (const fn of listeners.get("paint") ?? []) fn(ev);
    },
  };
}

function makeFakeDevice() {
  const drawnSources: unknown[] = [];
  const device: GpuDeviceLike = {
    limits: { maxTextureDimension2D: 4096 },
    queue: {
      writeBuffer: () => undefined,
      writeTexture: () => undefined,
      copyExternalImageToTexture: () => undefined,
      drawElementImageToTexture: (src) => {
        drawnSources.push(src.source);
      },
      submit: () => undefined,
    },
    createShaderModule: () => ({}),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBuffer: (d) => ({ size: d.size, destroy: () => undefined }),
    createTexture: (d) => ({
      width: d.size[0],
      height: d.size[1],
      createView: () => ({}),
      destroy: () => undefined,
    }),
    createSampler: () => ({}),
    createBindGroup: (desc) => ({ bindGroup: desc }),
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
  return { device, pipeline, drawnSources };
}

function makeDesc(nodeId: string): ImageAssetDescriptor {
  return {
    texture_id: 1,
    kind: "widget_html",
    node_id: nodeId,
    data_url_hash: 12345,
    world_width: 200,
    world_height: 150,
    target_px_w: 400,
    target_px_h: 300,
  };
}

void describe("HtmlInCanvasPool upload pacing", () => {
  void it("paces booted background uploads to 1 per paint while letting active widgets upload immediately", () => {
    const { canvas, getPaintRequests, dispatchPaint } = makeCanvas();
    const { device, pipeline, drawnSources } = makeFakeDevice();
    const pool = new HtmlInCanvasPool({
      canvas,
      device,
      pipeline,
      sampler: {},
      maxDim: 4096,
      scheduler: { bootGraceMs: 0 },
    });
    const el1 = { id: "w1", style: {} } as unknown as HTMLElement;
    const el2 = { id: "w2", style: {} } as unknown as HTMLElement;
    const el3 = { id: "w3", style: {} } as unknown as HTMLElement;
    const elActive = { id: "wa", style: {} } as unknown as HTMLElement;

    pool.registerLiveElement("w1", el1);
    pool.registerLiveElement("w2", el2);
    pool.registerLiveElement("w3", el3);
    pool.registerLiveElement("wa", elActive);
    pool.setElementTier("wa", "active");

    // Initial boot paint marks all 4 booted (bootGraceMs: 0).
    dispatchPaint();
    drawnSources.length = 0;
    const paintsAfterBoot = getPaintRequests();

    // Post-zoom full dirty paint: uploads 1 booted background widget + the active widget, scheduling next paint.
    dispatchPaint([el1, el2, el3, elActive]);
    assert.deepEqual(drawnSources, [el1, elActive]);
    assert.equal(getPaintRequests(), paintsAfterBoot + 1);

    // Resolving while paced drain is pending reuses textures without synchronous drawElementImageToTexture.
    assert.equal(pool.resolve(makeDesc("w1")) !== null, true);
    assert.deepEqual(drawnSources, [el1, elActive]);

    // Subsequent paints drain w2 then w3 sequentially without re-uploading w1 or wa.
    dispatchPaint([]);
    assert.deepEqual(drawnSources, [el1, elActive, el2]);
    assert.equal(getPaintRequests(), paintsAfterBoot + 2);

    dispatchPaint([]);
    assert.deepEqual(drawnSources, [el1, elActive, el2, el3]);
    assert.equal(getPaintRequests(), paintsAfterBoot + 2);

    // Unsolicited empty/unspecified paint events at rest must never re-upload or wake the loop.
    let dirtyAfterIdle = 0;
    pool.setOnDirty(() => {
      dirtyAfterIdle += 1;
    });
    const drawsAtRest = drawnSources.length;
    dispatchPaint([]);
    dispatchPaint();
    dispatchPaint([]);
    assert.equal(drawnSources.length, drawsAtRest);
    assert.equal(dirtyAfterIdle, 0);

    pool.dispose();
  });

  void it("defers initial snapshot-backed and latched dirty uploads to paint instead of stalling render()", () => {
    const { canvas, getPaintRequests, dispatchPaint } = makeCanvas();
    const { device, pipeline, drawnSources } = makeFakeDevice();
    const pool = new HtmlInCanvasPool({ canvas, device, pipeline, sampler: {}, maxDim: 4096 });
    const el = { id: "w-snap", style: {} } as unknown as HTMLElement;
    pool.registerLiveElement("w-snap", el);
    const paintsAfterReg = getPaintRequests();

    // Before first paint, a snapshot-backed widget yields null so render() draws its cached snapshot at 0ms.
    assert.equal(pool.resolve(makeDesc("w-snap")), null);
    assert.equal(drawnSources.length, 0);

    // Paint event uploads cleanly on Blink's paint turn.
    dispatchPaint([el]);
    assert.deepEqual(drawnSources, [el]);
    assert.ok(pool.resolve(makeDesc("w-snap")));

    // Subsequent dirty repaint without an already-scheduled paint reuses the latched texture and schedules paint.
    pool.notifyLiveRepaint("w-snap");
    assert.equal(getPaintRequests(), paintsAfterReg + 1);
    assert.ok(pool.resolve(makeDesc("w-snap")));
    assert.equal(drawnSources.length, 1);

    pool.dispose();
  });
});
