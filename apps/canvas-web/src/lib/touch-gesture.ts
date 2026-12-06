// Pure multi-touch gesture tracker for simultaneous 2-finger pan and midpoint pinch-zoom.
// Designed for iOS Safari / iPadOS / touch browsers with clean 1->2->1 finger transitions:
// - Entering 2-finger mode signals the caller to cancel any in-progress 1-finger tool stroke.
// - Dropping from 2->1 finger latches multi-touch until all fingers lift so releasing one
//   finger never injects an accidental ink dot or selection drag.
// - Returning from 1->2 fingers (or 3->2 fingers) re-seeds the active pair with zero jump.

interface TouchPoint {
  x: number;
  y: number;
}

export interface MultiTouchDelta {
  dx: number;
  dy: number;
  anchorX: number;
  anchorY: number;
  scale: number;
}

export type TouchDownOutcome = "single" | "enter_multi" | "ignore";

export type TouchMoveOutcome = { kind: "single" } | { kind: "transform"; delta: MultiTouchDelta } | { kind: "ignore" };

export type TouchEndOutcome = "single" | "ignore";

const MIN_PINCH_DIST = 10;
const MIN_STEP_SCALE = 0.1;
const MAX_STEP_SCALE = 10;

function clampScale(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return 1;
  return Math.max(MIN_STEP_SCALE, Math.min(MAX_STEP_SCALE, ratio));
}

function pairMetrics(a: TouchPoint, b: TouchPoint): { cx: number; cy: number; dist: number } {
  return {
    cx: (a.x + b.x) * 0.5,
    cy: (a.y + b.y) * 0.5,
    dist: Math.hypot(b.x - a.x, b.y - a.y),
  };
}

/** Tracks active touch pointers and emits 1:1 pan + pinch-zoom deltas around the midpoint. */
export class MultiTouchTracker {
  private pointers = new Map<number, TouchPoint>();
  private pair: [number, number] | null = null;
  private prevCx = 0;
  private prevCy = 0;
  private prevDist = 0;
  private latched = false;

  /** True whenever any touch finger is active or latched from a multi-touch gesture. */
  hasActiveTouch(): boolean {
    return this.pointers.size > 0 || this.latched;
  }

  pointerDown(id: number, x: number, y: number): TouchDownOutcome {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return "ignore";
    this.pointers.set(id, { x, y });
    if (this.pointers.size === 1) {
      return this.latched ? "ignore" : "single";
    }
    const entering = !this.latched;
    this.latched = true;
    if (this.pair === null) {
      this.seedPair();
    }
    return entering ? "enter_multi" : "ignore";
  }

  pointerMove(id: number, x: number, y: number): TouchMoveOutcome {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return { kind: "ignore" };
    if (!this.pointers.has(id)) return { kind: "ignore" };
    this.pointers.set(id, { x, y });
    if (!this.latched) return { kind: "single" };
    if (!this.pair || (id !== this.pair[0] && id !== this.pair[1])) {
      return { kind: "ignore" };
    }
    const delta = this.computeDelta();
    return delta ? { kind: "transform", delta } : { kind: "ignore" };
  }

  pointerEnd(id: number): TouchEndOutcome {
    if (!this.pointers.has(id)) return "ignore";
    this.pointers.delete(id);
    if (!this.latched) return "single";
    if (this.pointers.size === 0) {
      this.pair = null;
      this.latched = false;
    } else if (this.pointers.size === 1) {
      this.pair = null;
    } else if (this.pair && (id === this.pair[0] || id === this.pair[1])) {
      this.seedPair();
    }
    return "ignore";
  }

  reset(): void {
    this.pointers.clear();
    this.pair = null;
    this.prevCx = 0;
    this.prevCy = 0;
    this.prevDist = 0;
    this.latched = false;
  }

  private seedPair(): void {
    const ids = [...this.pointers.keys()];
    const idA = ids[0];
    const idB = ids[1];
    if (idA === undefined || idB === undefined) return;
    const a = this.pointers.get(idA);
    const b = this.pointers.get(idB);
    if (!a || !b) return;
    this.pair = [idA, idB];
    const { cx, cy, dist } = pairMetrics(a, b);
    this.prevCx = cx;
    this.prevCy = cy;
    this.prevDist = dist;
  }

  private computeDelta(): MultiTouchDelta | null {
    if (!this.pair) return null;
    const a = this.pointers.get(this.pair[0]);
    const b = this.pointers.get(this.pair[1]);
    if (!a || !b) return null;
    const { cx, cy, dist } = pairMetrics(a, b);
    const dx = cx - this.prevCx;
    const dy = cy - this.prevCy;
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(dx) || !Number.isFinite(dy)) {
      return null;
    }
    const scale = this.prevDist >= MIN_PINCH_DIST && dist >= MIN_PINCH_DIST ? clampScale(dist / this.prevDist) : 1;
    this.prevCx = cx;
    this.prevCy = cy;
    this.prevDist = dist;
    return { dx, dy, anchorX: cx, anchorY: cy, scale };
  }
}
