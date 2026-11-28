import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MultiTouchTracker } from "./touch-gesture.ts";

function assertClose(actual: number, expected: number, eps = 1e-6): void {
  assert.ok(Math.abs(actual - expected) <= eps, `expected ${actual} to be within ${eps} of ${expected}`);
}

void describe("MultiTouchTracker", () => {
  void it("routes single-finger lifecycle cleanly without entering multi-touch", () => {
    const tracker = new MultiTouchTracker();
    assert.equal(tracker.hasActiveTouch(), false);

    assert.equal(tracker.pointerDown(1, 100, 100), "single");
    assert.equal(tracker.hasActiveTouch(), true);
    assert.deepEqual(tracker.pointerMove(1, 120, 140), { kind: "single" });
    assert.equal(tracker.pointerEnd(1), "single");
    assert.equal(tracker.hasActiveTouch(), false);
  });

  void it("cancels 1-finger stroke when 2nd finger lands and pans 1:1 with centroid", () => {
    const tracker = new MultiTouchTracker();
    assert.equal(tracker.pointerDown(1, 100, 200), "single");
    assert.deepEqual(tracker.pointerMove(1, 102, 200), { kind: "single" });

    // Second finger lands -> enter multi-touch (caller cancels active 1-finger tool)
    assert.equal(tracker.pointerDown(2, 202, 200), "enter_multi");

    // Both fingers translate by (+30, -20) sequentially (distance stays 100)
    const m1 = tracker.pointerMove(1, 132, 180);
    assert.equal(m1.kind, "transform");
    const m2 = tracker.pointerMove(2, 232, 180);
    assert.equal(m2.kind, "transform");

    assertClose(m1.delta.dx + m2.delta.dx, 30);
    assertClose(m1.delta.dy + m2.delta.dy, -20);
    assertClose(m1.delta.scale * m2.delta.scale, 1);
    assertClose(m2.delta.anchorX, 182);
    assertClose(m2.delta.anchorY, 180);
  });

  void it("computes simultaneous pan and pinch-zoom keeping world anchor locked under midpoint", () => {
    const tracker = new MultiTouchTracker();
    tracker.pointerDown(1, 100, 100);
    tracker.pointerDown(2, 200, 100); // midpoint (150, 100), distance 100

    // Simulate camera math identical to Rust's apply_pan + apply_zoom
    let originX = 0;
    let originY = 0;
    let zoom = 1;
    const worldAtStartMidX = originX + 150 / zoom;
    const worldAtStartMidY = originY + 100 / zoom;

    const apply = (outcome: ReturnType<MultiTouchTracker["pointerMove"]>): void => {
      assert.equal(outcome.kind, "transform");
      const { dx, dy, anchorX, anchorY, scale } = outcome.delta;
      originX -= dx / zoom;
      originY -= dy / zoom;
      const worldBeforeZoomX = originX + anchorX / zoom;
      const worldBeforeZoomY = originY + anchorY / zoom;
      zoom *= scale;
      originX = worldBeforeZoomX - anchorX / zoom;
      originY = worldBeforeZoomY - anchorY / zoom;
    };

    // Fingers move to (140, 160) and (340, 160): midpoint shifts (+90, +60) to (240, 160), dist 100 -> 200 (2x zoom)
    apply(tracker.pointerMove(1, 140, 160));
    apply(tracker.pointerMove(2, 340, 160));

    assertClose(zoom, 2);
    const projectedX = (worldAtStartMidX - originX) * zoom;
    const projectedY = (worldAtStartMidY - originY) * zoom;
    assertClose(projectedX, 240);
    assertClose(projectedY, 160);
  });

  void it("latches across 2->1->0 lift and re-seeds across 2->1->2 without jump or accidental stroke", () => {
    const tracker = new MultiTouchTracker();
    assert.equal(tracker.pointerDown(1, 100, 100), "single");
    assert.equal(tracker.pointerDown(2, 200, 100), "enter_multi");

    // Lift finger 2 -> stays latched, remaining finger 1 moves must NOT start a stroke or pan
    assert.equal(tracker.pointerEnd(2), "ignore");
    assert.deepEqual(tracker.pointerMove(1, 180, 260), { kind: "ignore" });

    // Put finger 3 down far away -> re-seeds cleanly with ZERO jump on first move
    assert.equal(tracker.pointerDown(3, 380, 260), "ignore");
    const step = tracker.pointerMove(3, 380, 280); // midpoint shifts (0, +10)
    assert.equal(step.kind, "transform");
    assertClose(step.delta.dx, 0);
    assertClose(step.delta.dy, 10);

    // Lift both fingers -> latch clears only when 0 fingers remain
    assert.equal(tracker.pointerEnd(1), "ignore");
    assert.equal(tracker.hasActiveTouch(), true);
    assert.equal(tracker.pointerEnd(3), "ignore");
    assert.equal(tracker.hasActiveTouch(), false);

    // Next 1-finger touch works normally again
    assert.equal(tracker.pointerDown(4, 50, 50), "single");
    assert.deepEqual(tracker.pointerMove(4, 60, 60), { kind: "single" });
    assert.equal(tracker.pointerEnd(4), "single");
  });

  void it("handles 3-finger touch and re-seeds smoothly when a tracked pair finger lifts", () => {
    const tracker = new MultiTouchTracker();
    tracker.pointerDown(1, 100, 100);
    tracker.pointerDown(2, 200, 100);
    assert.equal(tracker.pointerDown(3, 300, 300), "ignore");

    // Moving the 3rd finger does not perturb the active pair
    assert.deepEqual(tracker.pointerMove(3, 350, 350), { kind: "ignore" });

    // Lifting finger 2 promotes pair (1, 3) at their current positions without jumping
    assert.equal(tracker.pointerEnd(2), "ignore");
    const step = tracker.pointerMove(1, 120, 100); // midpoint shifts (+10, 0)
    assert.equal(step.kind, "transform");
    assertClose(step.delta.dx, 10);
    assertClose(step.delta.dy, 0);
  });

  void it("guards against tiny finger separation and resets cleanly on blur", () => {
    const tracker = new MultiTouchTracker();
    tracker.pointerDown(1, 100, 100);
    tracker.pointerDown(2, 102, 100); // distance 2 < MIN_PINCH_DIST (10)
    const tiny = tracker.pointerMove(2, 120, 100);
    assert.equal(tiny.kind, "transform");
    assert.equal(tiny.delta.scale, 1);

    tracker.reset();
    assert.equal(tracker.hasActiveTouch(), false);
    assert.equal(tracker.pointerDown(9, 10, 10), "single");
  });
});
