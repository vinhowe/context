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

  void it("runs split probe strictly on demand via requestSplitProbe(), preserves split summary, and falls back", async () => {
    const unsupported = new GpuPassProfiler({} as unknown as GpuDeviceLike);
    assert.equal(unsupported.supported, false);
    unsupported.beginFrame(1000);
    assert.equal(unsupported.passWrites("main"), undefined);

    let backing = new BigUint64Array([10_000_000n, 16_400_000n]); // 6.4ms main pass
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
    for (let i = 0; i < 4; i++) await Promise.resolve();
    assert.equal(reports[0], "gpu: main=6.4ms");
    assert.equal(profiler.lastBreakdown(), "gpu: main=6.4ms");

    // Never auto-triggers split probes during normal panning (avoids extra loadOp="load" passes)
    profiler.beginFrame(4000);
    assert.equal(profiler.splitSubsystemsThisFrame, false);

    // Explicitly requesting a split probe runs it once on the next frame
    profiler.requestSplitProbe();
    profiler.beginFrame(4050);
    assert.equal(profiler.splitSubsystemsThisFrame, true);
    profiler.passWrites("grid");
    profiler.passWrites("slug");
    backing = new BigUint64Array([1_000_000n, 1_800_000n, 2_000_000n, 7_200_000n]);
    profiler.resolveAndCopy(encoder);
    profiler.scheduleReadback();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    assert.equal(profiler.lastBreakdown(), "gpu: main=6.4ms | pass: slug=5.2ms grid=0.8ms");

    // Subsequent light unsplit frame keeps the recent split breakdown attached for beacon reporting
    profiler.beginFrame(4100);
    assert.equal(profiler.splitSubsystemsThisFrame, false);
    profiler.passWrites("main");
    backing = new BigUint64Array([1_000_000n, 2_400_000n]);
    profiler.resolveAndCopy(encoder);
    profiler.scheduleReadback();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    assert.equal(profiler.lastBreakdown(), "gpu: main=1.4ms | pass: slug=5.2ms grid=0.8ms");
    profiler.dispose();
  });
});
