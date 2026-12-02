import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatSlowRenderPhase, type InkRunOp, planInkRunSteps } from "./ink-batch.ts";

function makeOp(id: number, rect: readonly [number, number, number, number], opacity: number, compIdx = -1): InkRunOp {
  const [x, y, w, h] = rect;
  return { start: id * 10, count: 10, opacity, minX: x, minY: y, maxX: x + w, maxY: y + h, compIdx };
}

void describe("planInkRunSteps (translucent ink pass batching)", () => {
  void it("batches 30 interleaved disjoint opaque + translucent strokes into a single scratch pass", () => {
    const ops: InkRunOp[] = [];
    let compIdx = 0;
    for (let i = 0; i < 60; i++) {
      const col = i % 10;
      const row = Math.floor(i / 10);
      const x = col * 240;
      const y = row * 180;
      const translucent = i % 2 === 1;
      ops.push(makeOp(i, [x, y, 200, 120], translucent ? 0.45 : 1.0, translucent ? compIdx++ : -1));
    }

    const steps = planInkRunSteps(ops);
    const opaqueSteps = steps.filter((s) => s.kind === "opaque");
    const batchSteps = steps.filter((s) => s.kind === "translucent_batch");
    assert.equal(opaqueSteps.length, 30);
    assert.equal(batchSteps.length, 1);
    const onlyBatch = batchSteps[0];
    assert.ok(onlyBatch);
    assert.equal(onlyBatch.items.length, 30);
    assert.equal(onlyBatch.firstCompIdx, 0);
  });

  void it("splits overlapping translucent strokes into separate isolated scratch passes", () => {
    const ops = [
      makeOp(0, [0, 0, 100, 100], 0.4, 0),
      makeOp(1, [50, 50, 100, 100], 0.4, 1),
      makeOp(2, [300, 0, 100, 100], 0.6, 2),
    ];
    const steps = planInkRunSteps(ops);
    assert.equal(steps.length, 2);
    const [first, second] = steps;
    assert.ok(first?.kind === "translucent_batch");
    assert.ok(second?.kind === "translucent_batch");
    assert.equal(first.items.length, 1);
    assert.equal(first.firstCompIdx, 0);
    assert.equal(second.items.length, 2);
    assert.equal(second.firstCompIdx, 1);
  });

  void it("flushes pending translucent strokes before an overlapping opaque stroke to preserve z-order", () => {
    const ops = [
      makeOp(0, [0, 0, 100, 100], 0.45, 0),
      makeOp(1, [300, 0, 100, 100], 1.0), // disjoint opaque -> can draw before flush
      makeOp(2, [40, 40, 80, 80], 1.0), // overlaps op 0 -> must flush op 0 first
    ];
    const steps = planInkRunSteps(ops);
    assert.deepEqual(
      steps.map((s) => s.kind),
      ["opaque", "translucent_batch", "opaque"],
    );
  });

  void it("formats slow WebGPU render sub-phases only when total >= 8ms", () => {
    assert.equal(
      formatSlowRenderPhase({
        uploadMs: 0.4,
        imageMs: 0.5,
        slugMs: 0.2,
        compMs: 0.1,
        acquireMs: 0.3,
        encodeMs: 0.4,
        submitMs: 0.2,
        totalMs: 2.1,
      }),
      null,
    );
    assert.equal(
      formatSlowRenderPhase({
        uploadMs: 0.4,
        imageMs: 12.2,
        slugMs: 0.2,
        compMs: 0.1,
        acquireMs: 174.6,
        encodeMs: 1.4,
        submitMs: 0.3,
        totalMs: 189.2,
      }),
      "img=12ms acq=175ms enc=1ms",
    );
  });
});
