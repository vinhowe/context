import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRotateCursorCss,
  formatCanvasCursor,
  isCoarsePrimaryPointer,
  observePrimaryInputCoarse,
  type PointerMediaQueryLike,
} from "./selection-overlay.ts";

void test("isCoarsePrimaryPointer queries (pointer: coarse) and defaults false without matchMedia", () => {
  assert.equal(isCoarsePrimaryPointer(undefined), false);
  const queries: string[] = [];
  assert.equal(
    isCoarsePrimaryPointer((q) => {
      queries.push(q);
      return { matches: true };
    }),
    true,
  );
  assert.deepEqual(queries, ["(pointer: coarse)"]);
  assert.equal(
    isCoarsePrimaryPointer(() => ({ matches: false })),
    false,
  );
});

void test("observePrimaryInputCoarse forwards media query changes and unsubscribes cleanly", () => {
  let current = false;
  const listeners = new Set<() => void>();
  const mq: PointerMediaQueryLike = {
    get matches() {
      return current;
    },
    addEventListener: (_type, fn) => listeners.add(fn),
    removeEventListener: (_type, fn) => listeners.delete(fn),
  };

  const seen: boolean[] = [];
  const stop = observePrimaryInputCoarse(
    (coarse) => seen.push(coarse),
    () => mq,
  );
  assert.equal(listeners.size, 1);

  current = true;
  for (const fn of listeners) fn();
  current = false;
  for (const fn of listeners) fn();
  assert.deepEqual(seen, [true, false]);

  stop();
  assert.equal(listeners.size, 0);
});

void test("formatCanvasCursor builds angle-rotated SVG cursors for rotate-* tokens and passes standard cursors through", () => {
  const nw = formatCanvasCursor("rotate-0");
  const ne = formatCanvasCursor("rotate-90");
  const sw = formatCanvasCursor("rotate-270");

  assert.match(nw, /^url\("data:image\/svg\+xml,/);
  assert.ok(nw.endsWith(") 12 12, grab"));
  assert.ok(decodeURIComponent(nw).includes("rotate(0 12 12)"));
  assert.ok(decodeURIComponent(ne).includes("rotate(90 12 12)"));
  assert.ok(decodeURIComponent(sw).includes("rotate(270 12 12)"));
  assert.equal(buildRotateCursorCss(450), ne);
  assert.equal(buildRotateCursorCss(-90), sw);

  assert.equal(formatCanvasCursor("ew-resize"), "ew-resize");
  assert.equal(formatCanvasCursor("grabbing"), "grabbing");
  assert.equal(formatCanvasCursor(""), "default");
});
