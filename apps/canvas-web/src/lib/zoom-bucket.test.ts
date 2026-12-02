import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { computeSettledZoomBucket } from "./zoom-bucket.ts";

void describe("computeSettledZoomBucket", () => {
  void it("steps cleanly through discrete rasterization buckets and caps by max backing edge", () => {
    const base = { worldWidth: 600, worldHeight: 400, dpr: 2 };
    assert.equal(computeSettledZoomBucket({ ...base, zoom: 0.5 }), 1);
    assert.equal(computeSettledZoomBucket({ ...base, zoom: 1.0 }), 1);
    assert.equal(computeSettledZoomBucket({ ...base, zoom: 1.4 }), 1.5);
    assert.equal(computeSettledZoomBucket({ ...base, zoom: 2.0 }), 2);
    assert.equal(computeSettledZoomBucket({ ...base, zoom: 2.8 }), 3);
    // 600 * 2 * 4 = 4800 > 3840 -> capped at 3x (3600px).
    assert.equal(computeSettledZoomBucket({ ...base, zoom: 5.0 }), 3);

    // Smaller 400x300 widget on 2x DPR can reach full 4x (3200px <= 3840).
    assert.equal(computeSettledZoomBucket({ worldWidth: 400, worldHeight: 300, dpr: 2, zoom: 4.5 }), 4);

    // Desktop 1280x800 frame on 2x DPR caps cleanly at 1.5x (3840px).
    assert.equal(computeSettledZoomBucket({ worldWidth: 1280, worldHeight: 800, dpr: 2, zoom: 3.0 }), 1.5);
  });

  void it("applies hysteresis around the previous bucket to prevent oscillation", () => {
    const base = { worldWidth: 500, worldHeight: 300, dpr: 2 };
    // Inside +/-15% of previous=2 (1.7..2.3) stays at 2.
    assert.equal(computeSettledZoomBucket({ ...base, zoom: 1.75, previous: 2 }), 2);
    assert.equal(computeSettledZoomBucket({ ...base, zoom: 2.25, previous: 2 }), 2);
    // Below 1.7 drops back to 1.5; above 2.55 promotes to 3.
    assert.equal(computeSettledZoomBucket({ ...base, zoom: 1.55, previous: 2 }), 1.5);
    assert.equal(computeSettledZoomBucket({ ...base, zoom: 2.6, previous: 2 }), 3);
    // If widget grew so previous bucket exceeds maxBackingEdgePx, clamps immediately.
    assert.equal(computeSettledZoomBucket({ worldWidth: 1280, worldHeight: 800, dpr: 2, zoom: 2.0, previous: 3 }), 1.5);
  });
});
