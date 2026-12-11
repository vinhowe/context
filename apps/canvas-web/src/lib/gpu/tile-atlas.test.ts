import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ImagePass } from "./image-pass.ts";
import { IMAGE_FLOATS_PER_QUAD } from "./image-shader.ts";
import { createFakeGpuDevice, createFakePass, makeTestFrame } from "./test-harness.ts";
import { TILE_POOL_CAPACITY_WEBGPU, TILE_PX, TILE_QUAD_FLOATS, TileAtlasPool } from "./tile-atlas.ts";
import { resolveNextHdrMode } from "./webgpu-surface.ts";

void describe("TileAtlasPool", () => {
  void it("defers 2d-array texture allocation until first layer bake", () => {
    const gpu = createFakeGpuDevice({ uniformSize: 48 });
    const pool = new TileAtlasPool(gpu.device, "bgra8unorm", gpu.uniformBuf);
    assert.equal(pool.isAllocated, false);
    assert.equal(gpu.textures.length, 0);

    pool.prepare(new Float32Array(TILE_QUAD_FLOATS));
    pool.encodeComposite(createFakePass(gpu.draws).pass);
    assert.equal(gpu.draws.length, 0);
    pool.dispose();
  });

  void it("allocates 512x512x64 texture_2d_array on bake and composites in one instanced draw call", () => {
    const gpu = createFakeGpuDevice({ uniformSize: 48 });
    const pool = new TileAtlasPool(gpu.device, "bgra8unorm", gpu.uniformBuf);

    const v0a = pool.layerView(3);
    const v0b = pool.layerView(3);
    assert.equal(v0a, v0b);
    assert.equal(pool.isAllocated, true);
    assert.equal(gpu.textures.length, 1);
    assert.deepEqual(gpu.textures[0]?.size, [TILE_PX, TILE_PX, TILE_POOL_CAPACITY_WEBGPU]);

    const quads = new Float32Array(TILE_QUAD_FLOATS * 4);
    pool.prepare(quads);
    pool.encodeComposite(createFakePass(gpu.draws).pass);
    assert.deepEqual(
      gpu.draws.map((d) => [d.vertexCount, d.instanceCount]),
      [[6, 4]],
    );
    assert.equal(gpu.writes.at(-1)?.byteLength, quads.byteLength);
    pool.dispose();
  });

  void it("releases backing texture array and rebuilds pipeline on SDR/HDR format switch", () => {
    const gpu = createFakeGpuDevice({ uniformSize: 48 });
    const pool = new TileAtlasPool(gpu.device, "bgra8unorm", gpu.uniformBuf);
    pool.layerView(0);
    assert.equal(gpu.textures[0]?.destroyed, false);

    pool.setTargetFormat("rgba16float");
    assert.equal(gpu.textures.at(0)?.destroyed, true);
    assert.equal(pool.isAllocated, false);

    pool.layerView(1);
    assert.equal(gpu.textures.length, 2);
    assert.equal(gpu.textures.at(1)?.format, "rgba16float");
    pool.dispose();
    assert.equal(gpu.textures.at(1)?.destroyed, true);
  });

  void it("tracks per-layer HDR presence and prevents SDR demotion ping-pong while tiled", () => {
    const gpu = createFakeGpuDevice({ uniformSize: 48 });
    const pool = new TileAtlasPool(gpu.device, "rgba16float", gpu.uniformBuf);
    pool.layerView(2);
    pool.setLayerHasHdr(2, true);
    assert.equal(pool.hasAnyHdr, true);

    const quads = new Float32Array(TILE_QUAD_FLOATS);
    quads[8] = 2;
    assert.equal(pool.hasVisibleHdr(quads), true);
    quads[8] = 3;
    assert.equal(pool.hasVisibleHdr(quads), false);

    // 2x2 downsample renders child quads into lazy 512x512 scratch, copies to target layer, and propagates HDR.
    const childQuads = new Float32Array(TILE_QUAD_FLOATS * 4);
    childQuads[8] = 2; // child 0 has HDR
    childQuads[TILE_QUAD_FLOATS + 8] = 3;
    const downsampleBake = {
      ...makeTestFrame({ viewportW: 512, viewportH: 512, zoom: 0.5 }),
      layer: 5,
      tilePx: TILE_PX,
      tileCompositeQuads: childQuads,
    };
    const uniforms = {
      uniformBuf: gpu.uniformBuf,
      reticleBuf: gpu.uniformBuf,
      uniformScratch: new Float32Array(12),
      reticleScratch: new Float32Array(12),
    };
    const parentHasHdr = pool.bakeDownsample(downsampleBake, uniforms, 3);
    assert.equal(parentHasHdr, true);
    assert.deepEqual(
      gpu.draws.map((d) => [d.vertexCount, d.instanceCount]),
      [[6, 4]],
    );
    assert.deepEqual(gpu.textureCopies, [{ dstZ: 5, size: [TILE_PX, TILE_PX, 1] }]);
    const parentQuad = new Float32Array(TILE_QUAD_FLOATS);
    parentQuad[8] = 5;
    assert.equal(pool.hasVisibleHdr(parentQuad), true);

    // While HDR tiles exist or tiled compositing is active, never demote HDR -> SDR even after hysteresis expires.
    const stayHdr = resolveNextHdrMode({
      surface: { isLinear: true, hdrCapable: true, hdrDisplayActive: true },
      hasVisibleHdr: false,
      pendingPromote: false,
      hasAnyHdrTiles: pool.hasAnyHdr,
      hasTiledQuads: true,
      nowMs: 10_000,
      lastHdrVisibleAtMs: 0,
      demoteHysteresisMs: 1500,
    });
    assert.equal(stayHdr.action, "none");
    assert.equal(stayHdr.wantHdr, true);

    // On an SDR tiled frame that discovers an HDR photo, defer promotion to the next direct-vector frame (zero blank flash).
    const deferPromote = resolveNextHdrMode({
      surface: { isLinear: false, hdrCapable: true, hdrDisplayActive: true },
      hasVisibleHdr: false,
      pendingPromote: true,
      hasAnyHdrTiles: false,
      hasTiledQuads: true,
      nowMs: 2_000,
      lastHdrVisibleAtMs: 0,
      demoteHysteresisMs: 1500,
    });
    assert.equal(deferPromote.action, "defer_tiled");

    pool.setTargetFormat("bgra8unorm");
    assert.equal(pool.hasAnyHdr, false);
    pool.dispose();
  });

  void it("clears ImagePass static prep cache on tile bakes so the subsequent main pass re-uploads quads", () => {
    const gpu = createFakeGpuDevice({ uniformSize: 48 });
    const pass = new ImagePass(gpu.device, "bgra8unorm", gpu.uniformBuf, {
      blobCache: {
        getImageBitmap: () => Promise.resolve({ status: "missing" }),
        getBlobBytes: () => Promise.resolve({ status: "missing" }),
        dispose: () => {},
      } as never,
    });
    const quad = new Float32Array(IMAGE_FLOATS_PER_QUAD);
    const makeFrame = (quads: Float32Array, staticEpoch?: bigint) =>
      makeTestFrame({
        ...(staticEpoch !== undefined ? { staticEpoch } : {}),
        staticImageQuadFloats: quads.length,
        imageQuads: quads,
        imageAssets: quads.length
          ? [
              {
                texture_id: 1,
                kind: "media_image",
                sha256: "b".repeat(64),
                world_width: 100,
                world_height: 100,
                target_px_w: 100,
                target_px_h: 100,
              },
            ]
          : [],
        imageAssetsEpoch: 1n,
      });
    const mainFrame = makeFrame(quad, 42n);
    pass.prepare(mainFrame, false);
    const writesAfterMain1 = gpu.writes.length;
    // Empty tile bake resets uploadedQuadCount and MUST clear lastStaticPrep.
    pass.prepare(makeFrame(new Float32Array(0)), true);
    // Subsequent main pass with the exact same staticEpoch=42n must re-upload instead of skipping!
    pass.prepare(mainFrame, false);
    assert.ok(gpu.writes.length > writesAfterMain1, "main pass must re-upload image quads after tile bake");
    pass.dispose();
  });
});
