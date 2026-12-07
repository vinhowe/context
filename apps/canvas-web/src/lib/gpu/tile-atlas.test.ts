import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TILE_POOL_CAPACITY_WEBGPU, TILE_PX, TILE_QUAD_FLOATS, TileAtlasPool } from "./tile-atlas.ts";
import type { GpuBufferLike, GpuDeviceLike, GpuPassLike, GpuTextureLike } from "./webgpu-types.ts";

interface FakeDeviceState {
  textures: { size: number[]; format: string; destroyed: boolean; viewDescs: unknown[] }[];
  buffers: { size: number; destroyed: boolean }[];
  writes: { byteLength: number }[];
  pipelinesCreated: number;
  draws: [number, number | undefined][];
}

function makeFakeDevice(): { device: GpuDeviceLike; uniformBuf: GpuBufferLike; state: FakeDeviceState } {
  const state: FakeDeviceState = { textures: [], buffers: [], writes: [], pipelinesCreated: 0, draws: [] };
  const makeBuf = (size: number): GpuBufferLike => {
    const rec = { size, destroyed: false };
    state.buffers.push(rec);
    return {
      size,
      destroy: () => {
        rec.destroyed = true;
      },
    };
  };
  const device: GpuDeviceLike = {
    queue: {
      writeBuffer: (_buf, _offset, data) => {
        state.writes.push({ byteLength: data.byteLength });
      },
      writeTexture: () => {},
      copyExternalImageToTexture: () => {},
      submit: () => {},
    },
    createShaderModule: () => ({}),
    createRenderPipeline: () => {
      state.pipelinesCreated += 1;
      return { getBindGroupLayout: () => ({}) };
    },
    createBuffer: ({ size }) => makeBuf(size),
    createTexture: ({ size, format }): GpuTextureLike => {
      const rec = { size: [...size], format, destroyed: false, viewDescs: [] as unknown[] };
      state.textures.push(rec);
      return {
        width: size[0],
        height: size[1],
        createView: (desc) => {
          rec.viewDescs.push(desc);
          return { desc };
        },
        destroy: () => {
          rec.destroyed = true;
        },
      };
    },
    createSampler: () => ({}),
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({
      beginRenderPass: () => ({ setPipeline: () => {}, setBindGroup: () => {}, draw: () => {}, end: () => {} }),
      finish: () => ({}),
    }),
    destroy: () => {},
  };
  return { device, uniformBuf: makeBuf(48), state };
}

function makeFakePass(draws: [number, number | undefined][]): GpuPassLike {
  return {
    setPipeline: () => {},
    setBindGroup: () => {},
    draw: (v, inst) => {
      draws.push([v, inst]);
    },
    end: () => {},
  };
}

void describe("TileAtlasPool", () => {
  void it("defers 2d-array texture allocation until first layer bake", () => {
    const { device, uniformBuf, state } = makeFakeDevice();
    const pool = new TileAtlasPool(device, "bgra8unorm", uniformBuf);
    assert.equal(pool.isAllocated, false);
    assert.equal(state.textures.length, 0);

    pool.prepare(new Float32Array(TILE_QUAD_FLOATS));
    pool.encodeComposite(makeFakePass(state.draws));
    assert.equal(state.draws.length, 0);
    pool.dispose();
  });

  void it("allocates 512x512x64 texture_2d_array on bake and composites in one instanced draw call", () => {
    const { device, uniformBuf, state } = makeFakeDevice();
    const pool = new TileAtlasPool(device, "bgra8unorm", uniformBuf);

    const v0a = pool.layerView(3);
    const v0b = pool.layerView(3);
    assert.equal(v0a, v0b);
    assert.equal(pool.isAllocated, true);
    assert.equal(state.textures.length, 1);
    assert.deepEqual(state.textures[0]?.size, [TILE_PX, TILE_PX, TILE_POOL_CAPACITY_WEBGPU]);

    const quads = new Float32Array(TILE_QUAD_FLOATS * 4);
    pool.prepare(quads);
    pool.encodeComposite(makeFakePass(state.draws));
    assert.deepEqual(state.draws, [[6, 4]]);
    assert.equal(state.writes.at(-1)?.byteLength, quads.byteLength);
    pool.dispose();
  });

  void it("releases backing texture array and rebuilds pipeline on SDR/HDR format switch", () => {
    const { device, uniformBuf, state } = makeFakeDevice();
    const pool = new TileAtlasPool(device, "bgra8unorm", uniformBuf);
    pool.layerView(0);
    assert.equal(state.textures[0]?.destroyed, false);

    pool.setTargetFormat("rgba16float");
    assert.equal(state.textures.at(0)?.destroyed, true);
    assert.equal(pool.isAllocated, false);

    pool.layerView(1);
    assert.equal(state.textures.length, 2);
    assert.equal(state.textures.at(1)?.format, "rgba16float");
    pool.dispose();
    assert.equal(state.textures.at(1)?.destroyed, true);
  });
});
