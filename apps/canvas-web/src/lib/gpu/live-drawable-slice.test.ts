import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ImageAssetDescriptor } from "../wasm/types.ts";
import { type DrawableCanvasLike, HtmlInCanvasPool } from "./html-in-canvas.ts";
import { createStagingBuffers, type ResolvedSlot } from "./image-assets.ts";
import { IMAGE_FLOATS_PER_QUAD, IMAGE_STATE_TEXTURE } from "./image-shader.ts";
import {
  computeLiveDrawableSlice,
  computeVisibleQuadUvRect,
  FULL_UV_RECT,
  remapQuadUvsForSlice,
  uvRectCovers,
} from "./live-drawable-slice.ts";
import { prepareImageQuadSlots } from "./webgpu-pipelines.ts";
import type { GpuDeviceLike, GpuPipelineLike } from "./webgpu-types.ts";

void describe("live-drawable-slice", () => {
  void it("uses full widget when it fits inside maxBackingEdgePx and clips to viewport slice at deep zoom", () => {
    // 1280x920 widget at 1x zoom on 1440x900 @ 2x DPR -> fits in 3840px (2560x1840) as full slice.
    const at1x = computeLiveDrawableSlice({
      widget: { screen_x: 80, screen_y: 0, screen_width: 1280, screen_height: 920, zoom: 1, rotation_rad: 0 },
      viewportW: 1440,
      viewportH: 900,
      dpr: 2,
      cameraMoving: false,
    });
    assert.equal(at1x.isFull, true);
    assert.equal(at1x.rasterScale, 1);
    assert.deepEqual(at1x.uvRect, FULL_UV_RECT);

    // Zoom into center of the same 1280x920 widget at 8x -> full widget would be 20480px,
    // so it clips to the visible viewport + overscan and achieves full 8x vector rasterization within 3840px!
    const z = 8;
    const screenW = 1280 * z;
    const screenH = 920 * z;
    const at8x = computeLiveDrawableSlice({
      widget: {
        screen_x: 720 - screenW * 0.5,
        screen_y: 450 - screenH * 0.5,
        screen_width: screenW,
        screen_height: screenH,
        zoom: z,
        rotation_rad: 0,
      },
      viewportW: 1440,
      viewportH: 900,
      dpr: 2,
      cameraMoving: false,
      previous: at1x,
    });
    assert.equal(at8x.isFull, false);
    assert.equal(at8x.rasterScale, 8);
    assert.ok(at8x.hostCssW * 2 <= 3840);
    assert.ok(at8x.hostCssH * 2 <= 3840);
    assert.ok(at8x.uvRect.u0 > 0.3 && at8x.uvRect.u1 < 0.7);
    assert.ok(at8x.uvRect.v0 > 0.3 && at8x.uvRect.v1 < 0.7);
  });

  void it("preserves the cached slice during small pans inside overscan and re-centers when panning past it", () => {
    const z = 8;
    const sw = 1280 * z;
    const sh = 920 * z;
    const baseWidget = {
      screen_x: 720 - sw * 0.5,
      screen_y: 450 - sh * 0.5,
      screen_width: sw,
      screen_height: sh,
      zoom: z,
      rotation_rad: 0,
    };
    const initial = computeLiveDrawableSlice({
      widget: baseWidget,
      viewportW: 1440,
      viewportH: 900,
      dpr: 2,
      cameraMoving: false,
    });
    // Small 100px pan mid-gesture stays inside the 240px overscan -> returns identical previous slice (0 GPU work).
    const smallPan = computeLiveDrawableSlice({
      widget: { ...baseWidget, screen_x: baseWidget.screen_x + 100 },
      viewportW: 1440,
      viewportH: 900,
      dpr: 2,
      cameraMoving: true,
      previous: initial,
    });
    assert.equal(smallPan, initial);

    // Large 400px pan exceeds overscan -> re-centers slice immediately so edges never smear.
    const bigPan = computeLiveDrawableSlice({
      widget: { ...baseWidget, screen_x: baseWidget.screen_x + 400 },
      viewportW: 1440,
      viewportH: 900,
      dpr: 2,
      cameraMoving: true,
      previous: initial,
    });
    assert.notEqual(bigPan, initial);
    assert.ok(bigPan.cropX < initial.cropX);
  });

  void it("remaps quad UVs so slice endpoints [u0, v0]..[u1, v1] sample texture [0, 0]..[1, 1]", () => {
    const id = remapQuadUvsForSlice(FULL_UV_RECT);
    assert.deepEqual(id, { uMin: 0, vMin: 0, uMax: 1, vMax: 1 });

    const uv = { u0: 0.25, v0: 0.5, u1: 0.75, v1: 1.0 };
    const r = remapQuadUvsForSlice(uv);
    // mix(uMin, uMax, u0) === 0 and mix(uMin, uMax, u1) === 1
    assert.ok(Math.abs(r.uMin + (r.uMax - r.uMin) * uv.u0) < 1e-6);
    assert.ok(Math.abs(r.uMin + (r.uMax - r.uMin) * uv.u1 - 1) < 1e-6);
    assert.ok(Math.abs(r.vMin + (r.vMax - r.vMin) * uv.v0) < 1e-6);
    assert.ok(Math.abs(r.vMin + (r.vMax - r.vMin) * uv.v1 - 1) < 1e-6);
  });

  void it("preserves full 8x vector crispness within 3840px on a 14-inch Retina viewport (1512x982 @ 2x)", () => {
    const z = 8;
    const sw = 1280 * z;
    const sh = 920 * z;
    const slice = computeLiveDrawableSlice({
      widget: {
        screen_x: 756 - sw * 0.5,
        screen_y: 491 - sh * 0.5,
        screen_width: sw,
        screen_height: sh,
        zoom: z,
        rotation_rad: 0,
      },
      viewportW: 1512,
      viewportH: 982,
      dpr: 2,
      cameraMoving: false,
    });
    assert.equal(slice.isFull, false);
    assert.equal(slice.rasterScale, 8);
    assert.ok(slice.hostCssW * 2 <= 3840);
    assert.ok(slice.hostCssH * 2 <= 3840);
  });

  void it("writes remapped slice UVs into staging quad buffers in prepareImageQuadSlots", () => {
    const quads = new Float32Array(IMAGE_FLOATS_PER_QUAD);
    const u32View = new Uint32Array(quads.buffer);
    quads[4] = 0;
    quads[5] = 0;
    quads[6] = 1;
    quads[7] = 1;
    u32View[11] = 1;
    const uvRect = { u0: 0.25, v0: 0.5, u1: 0.75, v1: 1.0 };
    const slotByTexId = new Map<number, ResolvedSlot>([[1, { state: IMAGE_STATE_TEXTURE, bindGroup: "bg1", uvRect }]]);
    const quadBindGroups: unknown[] = [];
    const prepared = prepareImageQuadSlots({
      quads,
      quadCount: 1,
      staging: createStagingBuffers(IMAGE_FLOATS_PER_QUAD),
      slotByTexId,
      fallbackBindGroup: "fb",
      quadBindGroups,
    });
    assert.equal(quadBindGroups[0], "bg1");
    assert.equal(prepared.staging.f32[4], -0.5);
    assert.equal(prepared.staging.f32[5], -1);
    assert.equal(prepared.staging.f32[6], 1.5);
    assert.equal(prepared.staging.f32[7], 1);
  });

  void it("swaps slice UVs atomically on paint and skips GPU snapshot capture while clipped", () => {
    const listeners = new Map<string, ((ev: Event) => void)[]>();
    let paintRequests = 0;
    let sizeW = 2560;
    let sizeH = 1840;
    const canvas = {
      content: "fallback",
      setAttribute: () => undefined,
      addEventListener: (t: string, fn: (ev: Event) => void) => {
        const list = listeners.get(t) ?? [];
        list.push(fn);
        listeners.set(t, list);
      },
      removeEventListener: () => undefined,
      requestPaint: () => {
        paintRequests += 1;
      },
      getElementImageDefaultSize: () => ({ width: sizeW, height: sizeH }),
    } as unknown as DrawableCanvasLike;

    let drawCalls = 0;
    const device: GpuDeviceLike = {
      limits: { maxTextureDimension2D: 4096 },
      queue: {
        writeBuffer: () => undefined,
        writeTexture: () => undefined,
        copyExternalImageToTexture: () => undefined,
        drawElementImageToTexture: () => {
          drawCalls += 1;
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
      createBindGroup: (d) => ({ d }),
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
    const pool = new HtmlInCanvasPool({ canvas, device, pipeline, sampler: {}, maxDim: 4096 });
    const hostEl = { tagName: "DIV" } as unknown as HTMLElement;
    const desc: ImageAssetDescriptor = {
      texture_id: 1,
      kind: "widget_html",
      node_id: "w-slice",
      world_width: 1280,
      world_height: 920,
      target_px_w: 2560,
      target_px_h: 1840,
    };

    pool.registerLiveElement("w-slice", hostEl);
    const s0 = pool.resolve(desc);
    assert.ok(s0);
    assert.equal(s0.uvRect, undefined);
    assert.equal(drawCalls, 1);

    // Slice changes: must hold old full texture + undefined uvRect until Blink fires `paint`.
    const clippedUv = { u0: 0.4, v0: 0.4, u1: 0.6, v1: 0.6 };
    sizeW = 3200;
    sizeH = 2400;
    pool.setLiveElementSlice("w-slice", clippedUv);
    assert.equal(paintRequests, 2);
    const sBeforePaint = pool.resolve(desc);
    assert.ok(sBeforePaint);
    assert.equal(sBeforePaint.uvRect, undefined);
    assert.equal(drawCalls, 1);
    assert.equal(pool.captureLiveSnapshot("w-slice"), null);

    // Blink fires `paint` -> uploads new slice texture and atomically commits `uvRect` while stashing base texture.
    for (const fn of listeners.get("paint") ?? []) fn({ changedElements: [hostEl] } as unknown as Event);
    assert.equal(drawCalls, 2);
    const sAfterPaint = pool.resolve(desc, { u0: 0.45, v0: 0.45, u1: 0.55, v1: 0.55 });
    assert.ok(sAfterPaint);
    assert.deepEqual(sAfterPaint.uvRect, clippedUv);
    // Zooming out past `clippedUv` before the next paint falls back to the stashed full-frame base texture.
    const sZoomedOut = pool.resolve(desc, FULL_UV_RECT);
    assert.ok(sZoomedOut);
    assert.equal(sZoomedOut.uvRect, undefined);
    assert.equal(pool.captureLiveSnapshot("w-slice"), null);

    // Verify visible quad UV projection matches deep-zoom vs full-frame coverage checks.
    const visZoomedIn = computeVisibleQuadUvRect(
      { originRelX: -320, originRelY: -287.5, worldW: 1000, worldH: 800, rotationRad: 0 },
      { zoom: 4, viewportW: 1440, viewportH: 900 },
    );
    assert.equal(uvRectCovers({ u0: 0.25, v0: 0.25, u1: 0.75, v1: 0.75 }, visZoomedIn), true);
    const visZoomedOut = computeVisibleQuadUvRect(
      { originRelX: 0, originRelY: 0, worldW: 1000, worldH: 800, rotationRad: 0 },
      { zoom: 1, viewportW: 1440, viewportH: 900 },
    );
    assert.equal(uvRectCovers({ u0: 0.25, v0: 0.25, u1: 0.75, v1: 0.75 }, visZoomedOut), false);

    // Full-frame rasterScale bump (same FULL_UV_RECT): must still hold previous texture until `paint`.
    pool.setLiveElementSlice("w-slice", FULL_UV_RECT);
    for (const fn of listeners.get("paint") ?? []) fn({ changedElements: [hostEl] } as unknown as Event);
    assert.equal(drawCalls, 3);
    sizeW = 3840;
    sizeH = 2760;
    pool.setLiveElementSlice("w-slice", FULL_UV_RECT);
    assert.ok(pool.resolve(desc));
    assert.equal(drawCalls, 3);
    for (const fn of listeners.get("paint") ?? []) fn({ changedElements: [hostEl] } as unknown as Event);
    assert.equal(drawCalls, 4);

    // waitForReady keeps resolve() returning null (snapshot fallback) until setLiveElementReady(id, true).
    const gatedEl = { tagName: "DIV" } as unknown as HTMLElement;
    const gatedDesc: ImageAssetDescriptor = { ...desc, node_id: "w-gated" };
    pool.registerLiveElement("w-gated", gatedEl, { waitForReady: true });
    assert.equal(pool.resolve(gatedDesc), null);
    for (const fn of listeners.get("paint") ?? []) fn({ changedElements: [gatedEl] } as unknown as Event);
    assert.equal(drawCalls, 4);
    assert.equal(pool.resolve(gatedDesc), null);

    pool.setLiveElementReady("w-gated", true);
    assert.ok(pool.resolve(gatedDesc));
    assert.equal(drawCalls, 5);
    pool.dispose();
  });
});
