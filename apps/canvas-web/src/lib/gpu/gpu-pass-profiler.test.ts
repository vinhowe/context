import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GpuPassProfiler, summarizePassTimestamps } from "./gpu-pass-profiler.ts";
import type { GpuBufferLike, GpuCommandEncoderLike, GpuDeviceLike } from "./webgpu-types.ts";

void describe("GpuPassProfiler (WebGPU timestamp-query)", () => {
  void it("aggregates and ranks nanosecond pass timestamp pairs cleanly", () => {
    const raw = new BigUint64Array([
      1_000_000n,
      1_400_000n, // grid 0.4ms
      2_000_000n,
      38_500_000n, // slug 36.5ms
      39_000_000n,
      43_200_000n, // image 4.2ms
      44_000_000n,
      45_500_000n, // ink 1.5ms
    ]);
    const report = summarizePassTimestamps(raw, ["grid", "slug", "image", "ink"], true);
    assert.ok(report);
    assert.equal(report.splitProbe, true);
    assert.ok(Math.abs(report.totalMs - 42.6) < 0.01);
    assert.equal(report.summary, "pass: slug=36.5ms image=4.2ms ink=1.5ms grid=0.4ms");
  });

  void it("triggers throttled split probe only after main pass exceeds 10ms and falls back when unsupported", async () => {
    const unsupported = new GpuPassProfiler({} as unknown as GpuDeviceLike);
    assert.equal(unsupported.supported, false);
    unsupported.beginFrame(1000);
    assert.equal(unsupported.passWrites("main"), undefined);

    const backing = new BigUint64Array([10_000_000n, 28_500_000n]); // 18.5ms main pass
    const mockBuf: GpuBufferLike = {
      size: 256,
      mapAsync: () => Promise.resolve(),
      getMappedRange: () => backing.buffer,
      unmap: () => undefined,
      destroy: () => undefined,
    };
    const device = {
      features: { has: (f: string) => f === "timestamp-query" },
      createQuerySet: () => ({ destroy: () => undefined }),
      createBuffer: () => mockBuf,
    } as unknown as GpuDeviceLike;

    const profiler = new GpuPassProfiler(device);
    assert.equal(profiler.supported, true);
    profiler.beginFrame(2000);
    assert.equal(profiler.splitSubsystemsThisFrame, false);
    assert.deepEqual(profiler.passWrites("main")?.beginningOfPassWriteIndex, 0);

    let resolved = false;
    const encoder = {
      resolveQuerySet: () => (resolved = true),
      copyBufferToBuffer: () => undefined,
    } as unknown as GpuCommandEncoderLike;
    assert.equal(profiler.resolveAndCopy(encoder), true);
    assert.equal(resolved, true);

    const reports: string[] = [];
    profiler.scheduleReadback((r) => reports.push(r.summary));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(reports[0], "gpu: main=18.5ms");
    assert.equal(profiler.lastBreakdown(), "gpu: main=18.5ms");

    // Next frame after 1500ms cooldown triggers a split probe because main was 18.5ms >= 10ms
    profiler.beginFrame(4000);
    assert.equal(profiler.splitSubsystemsThisFrame, true);
    profiler.dispose();
  });
});
