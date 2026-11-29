import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  anchorFromCoords,
  type BoxSize,
  buildPillStyle,
  clampPillCoords,
  DEFAULT_PILL_SIZE,
  defaultEdgeAnchor,
  loadPillAnchor,
  parsePillAnchor,
  type PillEdgeAnchor,
  resolvePillCoords,
  savePillAnchor,
} from "./pill-position.ts";

const LARGE: BoxSize = { width: 1440, height: 900 };
const SMALL: BoxSize = { width: 500, height: 400 };
const TINY: BoxSize = { width: 220, height: 180 };
const PILL: BoxSize = DEFAULT_PILL_SIZE;

function withMockStorage(initial: Record<string, string>, fn: (store: Map<string, string>) => void): void {
  const store = new Map<string, string>(Object.entries(initial));
  const prev = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const mock = {
    getItem: (key: string): string | null => store.get(key) ?? null,
    setItem: (key: string, value: string): void => {
      store.set(key, value);
    },
    removeItem: (key: string): void => {
      store.delete(key);
    },
  };
  Object.defineProperty(globalThis, "localStorage", { value: mock, configurable: true, writable: true });
  try {
    fn(store);
  } finally {
    if (prev) Object.defineProperty(globalThis, "localStorage", prev);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
}

void describe("pill-position edge-anchored layout", () => {
  void it("keeps default bottom-right anchor pinned across 1440x900 -> 500x400 -> 1440x900", () => {
    const anchor = defaultEdgeAnchor("bottom-right");
    assert.deepEqual(anchor, { hEdge: "right", hOffset: 16, vEdge: "bottom", vOffset: 16 });

    const atLarge = resolvePillCoords(anchor, LARGE, PILL);
    assert.deepEqual(atLarge, { x: LARGE.width - PILL.width - 16, y: LARGE.height - PILL.height - 16 });

    const atSmall = resolvePillCoords(anchor, SMALL, PILL);
    assert.deepEqual(atSmall, { x: SMALL.width - PILL.width - 16, y: SMALL.height - PILL.height - 16 });

    const backToLarge = resolvePillCoords(anchor, LARGE, PILL);
    assert.deepEqual(backToLarge, atLarge);

    assert.equal(
      buildPillStyle({ saved: null, anchor: "bottom-right", viewport: LARGE, pill: PILL }),
      "right: 16px; bottom: 16px;",
    );
    assert.equal(
      buildPillStyle({ saved: null, anchor: "bottom-right", viewport: SMALL, pill: PILL }),
      "right: 16px; bottom: 16px;",
    );
  });

  void it("preserves dragged corners and mid-edge anchors across shrink -> grow round-trips", () => {
    const cases: { label: string; coords: { x: number; y: number }; expected: PillEdgeAnchor }[] = [
      {
        label: "top-left",
        coords: { x: 20, y: 24 },
        expected: { hEdge: "left", hOffset: 20, vEdge: "top", vOffset: 24 },
      },
      {
        label: "top-right",
        coords: { x: LARGE.width - PILL.width - 18, y: 22 },
        expected: { hEdge: "right", hOffset: 18, vEdge: "top", vOffset: 22 },
      },
      {
        label: "bottom-left",
        coords: { x: 28, y: LARGE.height - PILL.height - 20 },
        expected: { hEdge: "left", hOffset: 28, vEdge: "bottom", vOffset: 20 },
      },
      {
        label: "bottom-right",
        coords: { x: LARGE.width - PILL.width - 16, y: LARGE.height - PILL.height - 16 },
        expected: { hEdge: "right", hOffset: 16, vEdge: "bottom", vOffset: 16 },
      },
      {
        label: "mid-right edge",
        coords: { x: LARGE.width - PILL.width - 12, y: 420 },
        expected: { hEdge: "right", hOffset: 12, vEdge: "top", vOffset: 420 },
      },
      {
        label: "mid-bottom edge",
        coords: { x: 640, y: LARGE.height - PILL.height - 14 },
        expected: { hEdge: "left", hOffset: 640, vEdge: "bottom", vOffset: 14 },
      },
    ];

    for (const tc of cases) {
      const saved = anchorFromCoords(tc.coords, LARGE, PILL);
      assert.deepEqual(saved, tc.expected, `${tc.label}: anchor`);

      const initialCoords = resolvePillCoords(saved, LARGE, PILL);
      const smallCoords = resolvePillCoords(saved, SMALL, PILL);
      assert.ok(smallCoords.x >= 8 && smallCoords.x + PILL.width <= SMALL.width - 8, `${tc.label}: small x inside`);
      assert.ok(smallCoords.y >= 8 && smallCoords.y + PILL.height <= SMALL.height - 8, `${tc.label}: small y inside`);

      const restoredCoords = resolvePillCoords(saved, LARGE, PILL);
      assert.deepEqual(restoredCoords, initialCoords, `${tc.label}: restored after grow`);
    }
  });

  void it("clamps safely under extreme shrink without mutating the stored anchor", () => {
    const saved: PillEdgeAnchor = { hEdge: "right", hOffset: 380, vEdge: "bottom", vOffset: 320 };
    const snapshot = structuredClone(saved);

    const tinyCoords = resolvePillCoords(saved, TINY, PILL);
    assert.ok(tinyCoords.x >= 8 && tinyCoords.x + PILL.width <= TINY.width - 8);
    assert.ok(tinyCoords.y >= 8 && tinyCoords.y + PILL.height <= TINY.height - 8);

    const tinyStyle = buildPillStyle({ saved, anchor: "bottom-right", viewport: TINY, pill: PILL });
    assert.equal(
      tinyStyle,
      `right: ${TINY.width - PILL.width - 8}px; left: auto; bottom: ${TINY.height - PILL.height - 8}px; top: auto;`,
    );

    // Stored anchor must remain untouched so growing back restores the exact original position.
    assert.deepEqual(saved, snapshot);
    const largeStyle = buildPillStyle({ saved, anchor: "bottom-right", viewport: LARGE, pill: PILL });
    assert.equal(largeStyle, "right: 380px; left: auto; bottom: 320px; top: auto;");
  });

  void it("clamps direct coordinates inside viewport margins", () => {
    assert.deepEqual(clampPillCoords({ x: -100, y: -50 }, SMALL, PILL), { x: 8, y: 8 });
    assert.deepEqual(clampPillCoords({ x: 9999, y: 9999 }, SMALL, PILL), {
      x: SMALL.width - PILL.width - 8,
      y: SMALL.height - PILL.height - 8,
    });
  });

  void it("parses new anchors cleanly and migrates legacy { x, y } storage values", () => {
    const legacyBottomRight = JSON.stringify({ x: LARGE.width - PILL.width - 16, y: LARGE.height - PILL.height - 16 });
    const migrated = parsePillAnchor(legacyBottomRight, LARGE, PILL);
    assert.deepEqual(migrated, {
      anchor: { hEdge: "right", hOffset: 16, vEdge: "bottom", vOffset: 16 },
      migrated: true,
    });

    // Even when legacy bottom-right coordinates are first loaded in a smaller viewport, they migrate to bottom-right.
    const migratedSmall = parsePillAnchor(legacyBottomRight, SMALL, PILL);
    assert.deepEqual(migratedSmall, {
      anchor: { hEdge: "right", hOffset: 8, vEdge: "bottom", vOffset: 8 },
      migrated: true,
    });

    const modern = JSON.stringify({ hEdge: "right", hOffset: 400, vEdge: "top", vOffset: 260 });
    const parsedModern = parsePillAnchor(modern, TINY, PILL);
    // Must preserve the stored 400/260 offsets even when parsed in a tiny viewport.
    assert.deepEqual(parsedModern, {
      anchor: { hEdge: "right", hOffset: 400, vEdge: "top", vOffset: 260 },
      migrated: false,
    });

    assert.equal(parsePillAnchor(null, LARGE, PILL), null);
    assert.equal(parsePillAnchor("{bad json", LARGE, PILL), null);
    assert.equal(parsePillAnchor(JSON.stringify({ x: "nope", y: 10 }), LARGE, PILL), null);
    assert.equal(
      parsePillAnchor(JSON.stringify({ hEdge: "center", hOffset: 10, vEdge: "top", vOffset: 10 }), LARGE, PILL),
      null,
    );
  });

  void it("loadPillAnchor migrates legacy storage in place and savePillAnchor clears on null", () => {
    const key = "context-dev-review:pill-pos:canvas";
    const legacy = JSON.stringify({ x: LARGE.width - PILL.width - 24, y: 18 });
    withMockStorage({ [key]: legacy }, (store) => {
      const loaded = loadPillAnchor(key, LARGE, PILL);
      assert.deepEqual(loaded, { hEdge: "right", hOffset: 24, vEdge: "top", vOffset: 18 });
      assert.deepEqual(JSON.parse(store.get(key)!), loaded);

      savePillAnchor(key, null);
      assert.equal(store.has(key), false);
    });
  });
});
