import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { packStrokeAtlas } from "./ink-atlas-pack.ts";
import { collectVisibleQuadUvByTexId, type LiveDrawableUvRect } from "./live-drawable-slice.ts";
import { SlugPass } from "./slug-pass.ts";
import { GLYPH_FLOATS_PER_INSTANCE } from "./slug-shader.ts";
import type { FrameView } from "./types.ts";
import { DynamicStorageBuffer, writeFrameUniforms } from "./webgpu-helpers.ts";
import type { GpuBufferLike, GpuDeviceLike } from "./webgpu-types.ts";

interface WriteCall {
  readonly buffer: GpuBufferLike;
  readonly offset: number;
  readonly byteLength: number;
  readonly firstFloat: number;
}

function makeFakeDevice() {
  const writes: WriteCall[] = [];
  const device: GpuDeviceLike = {
    queue: {
      writeBuffer: (buffer, offset, data) => {
        const view = ArrayBuffer.isView(data)
          ? new Float32Array(data.buffer, data.byteOffset, Math.floor(data.byteLength / 4))
          : new Float32Array(data);
        writes.push({ buffer, offset, byteLength: data.byteLength, firstFloat: view[0] ?? 0 });
      },
      writeTexture: () => undefined,
      copyExternalImageToTexture: () => undefined,
      submit: () => undefined,
    },
    createShaderModule: () => ({}),
    createRenderPipeline: () => ({ getBindGroupLayout: (idx) => ({ idx }) }),
    createBuffer: ({ size }) => ({ size, destroy: () => undefined }),
    createTexture: (desc) => ({
      width: desc.size[0],
      height: desc.size[1],
      createView: () => ({}),
      destroy: () => undefined,
    }),
    createSampler: () => ({}),
    createBindGroup: (desc) => desc,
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
  return { device, writes };
}

function makeFrame(overrides: Partial<FrameView> = {}): FrameView {
  return {
    originX: 100,
    originY: 200,
    zoom: 2,
    viewportW: 1280,
    viewportH: 800,
    dpr: 2,
    isDark: true,
    anchorOffsetRelX: -25,
    anchorOffsetRelY: 15,
    staticEpoch: 1n,
    staticRectFloats: 0,
    staticInkFloats: 0,
    staticGlyphFloats: 0,
    staticImageQuadFloats: 0,
    rects: new Float32Array(0),
    inkSegments: new Float32Array(0),
    drawOps: new Float32Array(0),
    glyphs: new Float32Array(0),
    slugCurves: new Float32Array(0),
    slugBands: new Uint32Array(0),
    slugEpoch: 0n,
    imageQuads: new Float32Array(0),
    imageAssets: [],
    imageAssetsEpoch: 0n,
    reticle: null,
    ...overrides,
  };
}

void describe("Retained Static/Dynamic WebGPU Uploads & Anchor Projection", () => {
  void it("writes 48-byte CameraUniforms including anchorOffsetRelX/Y", () => {
    const { device, writes } = makeFakeDevice();
    const uniformBuf = device.createBuffer({ size: 48, usage: 0 });
    const reticleBuf = device.createBuffer({ size: 32, usage: 0 });
    const scratch = new Float32Array(12);
    writeFrameUniforms(
      device,
      { uniformBuf, reticleBuf, uniformScratch: scratch, reticleScratch: new Float32Array(8) },
      makeFrame({ anchorOffsetRelX: -32.5, anchorOffsetRelY: 18.25 }),
      3,
    );
    assert.equal(writes.length, 1);
    assert.equal(writes[0]?.byteLength, 48);
    assert.equal(scratch[8], -32.5);
    assert.equal(scratch[9], 18.25);
    assert.equal(scratch[10], 0);
    assert.equal(scratch[11], 0);
  });

  void it("DynamicStorageBuffer skips static prefix on same staticEpoch and sub-uploads only dynamic tail", () => {
    const { device, writes } = makeFakeDevice();
    const uniformBuf = device.createBuffer({ size: 48, usage: 0 });
    const pipeline = device.createRenderPipeline({});
    const store = new DynamicStorageBuffer(device, pipeline, uniformBuf);

    // Frame 1: initial static prefix (120 floats = 480 bytes).
    const staticOnly = new Float32Array(120);
    staticOnly[0] = 7;
    store.upload(staticOnly, 120, 1n);
    assert.equal(writes.length, 1);
    assert.equal(writes[0]?.offset, 0);
    assert.equal(writes[0].byteLength, 480);

    // Frame 2: pure pan with same staticEpoch and no dynamic tail -> 0 writeBuffer calls!
    writes.length = 0;
    store.upload(staticOnly, 120, 1n);
    assert.equal(writes.length, 0);

    // Frame 3: wet-ink dynamic tail appended (24 floats = 96 bytes) -> sub-range upload at offset 480!
    const withTail = new Float32Array(144);
    withTail.set(staticOnly, 0);
    withTail[120] = 99;
    store.upload(withTail, 120, 1n);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].offset, 480);
    assert.equal(writes[0].byteLength, 96);
    assert.equal(writes[0].firstFloat, 99);

    // Frame 4: staticEpoch bump forces a full 0..byteLength upload.
    writes.length = 0;
    store.upload(withTail, 120, 2n);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].offset, 0);
    assert.equal(writes[0].byteLength, 576);
  });

  void it("SlugPass skips static glyph uploads when staticEpoch is unchanged", () => {
    const { device, writes } = makeFakeDevice();
    const uniformBuf = device.createBuffer({ size: 48, usage: 0 });
    const pass = new SlugPass(device, "bgra8unorm", uniformBuf);
    const glyphs = new Float32Array(GLYPH_FLOATS_PER_INSTANCE * 4);
    const frame1 = makeFrame({ glyphs, staticGlyphFloats: glyphs.length, staticEpoch: 5n });
    pass.prepare(frame1);
    assert.equal(writes.length, 1);
    assert.equal(writes[0]?.offset, 0);

    writes.length = 0;
    pass.prepare(frame1);
    assert.equal(writes.length, 0);

    const withDyn = new Float32Array(GLYPH_FLOATS_PER_INSTANCE * 5);
    withDyn[GLYPH_FLOATS_PER_INSTANCE * 4] = 42;
    pass.prepare(makeFrame({ glyphs: withDyn, staticGlyphFloats: glyphs.length, staticEpoch: 5n }));
    assert.equal(writes.length, 1);
    assert.equal(writes[0].offset, glyphs.byteLength);
    assert.equal(writes[0].byteLength, GLYPH_FLOATS_PER_INSTANCE * 4);
    assert.equal(writes[0].firstFloat, 42);
  });

  void it("projects anchor-relative translucent drawOps and image quad UV slices accurately", () => {
    // Anchor-relative world rect [100..200, 50..150] shifted by (-50, +10) at zoom 2 => screen [100..300, 120..320].
    const packed = packStrokeAtlas(
      [{ compIdx: 0, start: 0, count: 4, opacity: 0.5, minX: 100, minY: 50, maxX: 200, maxY: 150 }],
      { w: 1280, h: 800, dpr: 1, zoom: 2, anchorOffsetRelX: -50, anchorOffsetRelY: 10 },
    );
    assert.equal(packed.tiles.length, 1);
    assert.equal(packed.tiles[0]?.minX, 100);
    assert.equal(packed.tiles[0].minY, 120);
    assert.equal(packed.tiles[0].maxX, 300);
    assert.equal(packed.tiles[0].maxY, 320);

    const quads = new Float32Array(16);
    const u32 = new Uint32Array(quads.buffer);
    quads[0] = 500; // anchor-relative x
    quads[1] = 0;
    quads[2] = 400; // worldW
    quads[3] = 400; // worldH
    u32[11] = 7; // texture_id
    const out = new Map<number, LiveDrawableUvRect>();
    // With anchorOffsetRelX = -500, camera-relative x is 0 => full quad visible inside 1280x800 at zoom=1!
    collectVisibleQuadUvByTexId(
      quads,
      1,
      { zoom: 1, viewportW: 1280, viewportH: 800, anchorOffsetRelX: -500, anchorOffsetRelY: 0 },
      out,
    );
    const uv = out.get(7);
    assert.ok(uv);
    assert.equal(uv.u0, 0);
    assert.equal(uv.u1, 1);
  });
});
