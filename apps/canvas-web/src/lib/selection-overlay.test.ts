import assert from "node:assert/strict";
import test from "node:test";
import { computeRotateStem } from "./selection-overlay.ts";

void test("computeRotateStem anchors at midpoint of nw and ne corner handles", () => {
  const stem = computeRotateStem(
    [
      { kind: "nw", x: 100, y: 200 },
      { kind: "ne", x: 300, y: 200 },
      { kind: "se", x: 300, y: 350 },
      { kind: "sw", x: 100, y: 350 },
    ],
    { x: 200, y: 164 },
  );
  assert.deepEqual(stem, { x1: 200, y1: 200, x2: 200, y2: 164 });
});

void test("computeRotateStem tracks rotated selection boxes without an n middle handle", () => {
  const stem = computeRotateStem(
    [
      { kind: "nw", x: 250, y: 100 },
      { kind: "ne", x: 250, y: 300 },
      { kind: "se", x: 150, y: 300 },
      { kind: "sw", x: 150, y: 100 },
    ],
    { x: 286, y: 200 },
  );
  assert.deepEqual(stem, { x1: 250, y1: 200, x2: 286, y2: 200 });
});

void test("computeRotateStem returns null when rotate handle or top corners are missing", () => {
  assert.equal(computeRotateStem([], { x: 200, y: 164 }), null);
  assert.equal(
    computeRotateStem(
      [
        { kind: "nw", x: 100, y: 200 },
        { kind: "ne", x: 300, y: 200 },
      ],
      null,
    ),
    null,
  );
});
