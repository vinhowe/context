import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LiveTextureLumaProbe, remapSlicedUv } from "./live-luma-probe.ts";
import type { GpuBufferLike, GpuDeviceLike } from "./webgpu-types.ts";

function makeMockProbeDevice(resultLuma: number) {
  let resolveMap: (() => void) | null = null;
  let dispatches = 0;
  let lastUniforms: Float32Array | null = null;
  const outBuf = new Float32Array([resultLuma]);
  let unmapped = false;

  const device: GpuDeviceLike = {
    queue: {
      writeBuffer: (_buf, _off, data) => {
        if (data instanceof Float32Array) lastUniforms = new Float32Array(data);
      },
      writeTexture: () => undefined,
      submit: () => undefined,
      copyExternalImageToTexture: () => undefined,
    },
    createShaderModule: () => ({}),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBuffer: (desc) => {
      const buf: GpuBufferLike = {
        size: desc.size,
        destroy: () => undefined,
        mapAsync: () =>
          new Promise<void>((resolve) => {
            resolveMap = resolve;
          }),
        getMappedRange: () => outBuf.buffer,
        unmap: () => {
          unmapped = true;
        },
      };
      return buf;
    },
    createTexture: () => ({ width: 64, height: 64, createView: () => ({}), destroy: () => undefined }),
    createSampler: () => ({}),
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({
      beginRenderPass: () => ({
        setPipeline: () => undefined,
        setBindGroup: () => undefined,
        draw: () => undefined,
        end: () => undefined,
      }),
      beginComputePass: () => ({
        setPipeline: () => undefined,
        setBindGroup: () => undefined,
        dispatchWorkgroups: () => {
          dispatches += 1;
        },
        end: () => undefined,
      }),
      copyBufferToBuffer: () => undefined,
      finish: () => ({}),
    }),
    destroy: () => undefined,
  };

  return {
    device,
    finishMap: () => resolveMap?.(),
    getDispatches: () => dispatches,
    getLastUniforms: () => lastUniforms,
    wasUnmapped: () => unmapped,
  };
}

void describe("live-luma-probe", () => {
  void it("remaps quad UVs into a zoomed-in sliced texture sub-rect", () => {
    const [u, v] = remapSlicedUv(0.6, 0.75, { u0: 0.5, v0: 0.5, u1: 1.0, v1: 1.0 });
    assert.ok(Math.abs(u - 0.2) < 1e-6);
    assert.ok(Math.abs(v - 0.5) < 1e-6);
    assert.deepEqual(remapSlicedUv(0.3, 0.4, undefined), [0.3, 0.4]);
  });

  void it("dispatches once, guards overlapping in-flight probes as busy, and delivers mapped luma", async () => {
    const mock = makeMockProbeDevice(0.84);
    const probe = new LiveTextureLumaProbe(mock.device);
    const fakeTex = { width: 64, height: 64, createView: () => ({}), destroy: () => undefined };
    const received: number[] = [];

    const first = probe.probe(
      { texture: fakeTex, uvRect: { u0: 0.25, v0: 0.25, u1: 0.75, v1: 0.75 } },
      [{ u: 0.5, v: 0.5, weight: 1 }],
      (lum) => received.push(lum),
    );
    assert.equal(first, "dispatched");
    assert.equal(mock.getDispatches(), 1);
    const u = mock.getLastUniforms();
    assert.ok(u && Math.abs((u[0] ?? 0) - 0.5) < 1e-6 && Math.abs((u[1] ?? 0) - 0.5) < 1e-6);

    const second = probe.probe({ texture: fakeTex }, [{ u: 0.5, v: 0.5, weight: 1 }], (lum) => received.push(lum));
    assert.equal(second, "busy");
    assert.equal(mock.getDispatches(), 1);

    mock.finishMap();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(received.length, 1);
    assert.ok(Math.abs((received[0] ?? 0) - 0.84) < 1e-4);
    assert.equal(mock.wasUnmapped(), true);
    probe.dispose();
  });

  void it("ignores late readback completions after dispose", async () => {
    const mock = makeMockProbeDevice(0.9);
    const probe = new LiveTextureLumaProbe(mock.device);
    const fakeTex = { width: 64, height: 64, createView: () => ({}), destroy: () => undefined };
    const received: number[] = [];

    assert.equal(
      probe.probe({ texture: fakeTex }, [{ u: 0.5, v: 0.5, weight: 1 }], (lum) => received.push(lum)),
      "dispatched",
    );
    probe.dispose();
    mock.finishMap();
    await Promise.resolve();
    assert.equal(received.length, 0);
  });
});
