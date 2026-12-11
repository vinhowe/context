import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LiveTextureLumaProbe, remapSlicedUv } from "./live-luma-probe.ts";
import { createFakeGpuDevice, flushMicrotasks, makeFakeTexture } from "./test-harness.ts";

function makeProbeGpu(resultLuma: number) {
  return createFakeGpuDevice({ withCompute: true, mapReadBuffer: new Float32Array([resultLuma]).buffer });
}

void describe("live-luma-probe", () => {
  void it("remaps quad UVs into a zoomed-in sliced texture sub-rect", () => {
    const [u, v] = remapSlicedUv(0.6, 0.75, { u0: 0.5, v0: 0.5, u1: 1.0, v1: 1.0 });
    assert.ok(Math.abs(u - 0.2) < 1e-6);
    assert.ok(Math.abs(v - 0.5) < 1e-6);
    assert.deepEqual(remapSlicedUv(0.3, 0.4, undefined), [0.3, 0.4]);
  });

  void it("dispatches once, guards overlapping in-flight probes as busy, and delivers mapped luma", async () => {
    const gpu = makeProbeGpu(0.84);
    const probe = new LiveTextureLumaProbe(gpu.device);
    const fakeTex = makeFakeTexture();
    const received: number[] = [];

    const first = probe.probe(
      { texture: fakeTex, uvRect: { u0: 0.25, v0: 0.25, u1: 0.75, v1: 0.75 } },
      [{ u: 0.5, v: 0.5, weight: 1 }],
      (lum) => received.push(lum),
    );
    assert.equal(first, "dispatched");
    assert.equal(gpu.computeDispatches, 1);
    const u = gpu.lastFloatWrite;
    assert.ok(u && Math.abs((u[0] ?? 0) - 0.5) < 1e-6 && Math.abs((u[1] ?? 0) - 0.5) < 1e-6);

    const second = probe.probe({ texture: fakeTex }, [{ u: 0.5, v: 0.5, weight: 1 }], (lum) => received.push(lum));
    assert.equal(second, "busy");
    assert.equal(gpu.computeDispatches, 1);

    gpu.finishMap();
    await flushMicrotasks(2);
    assert.equal(received.length, 1);
    assert.ok(Math.abs((received[0] ?? 0) - 0.84) < 1e-4);
    assert.equal(gpu.unmappedCount > 0, true);
    probe.dispose();
  });

  void it("ignores late readback completions after dispose", async () => {
    const gpu = makeProbeGpu(0.9);
    const probe = new LiveTextureLumaProbe(gpu.device);
    const fakeTex = makeFakeTexture();
    const received: number[] = [];

    assert.equal(
      probe.probe({ texture: fakeTex }, [{ u: 0.5, v: 0.5, weight: 1 }], (lum) => received.push(lum)),
      "dispatched",
    );
    probe.dispose();
    gpu.finishMap();
    await flushMicrotasks(2);
    assert.equal(received.length, 0);
  });
});
