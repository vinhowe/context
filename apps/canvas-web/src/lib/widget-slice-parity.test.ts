import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import {
  computeLiveDrawableSlice,
  type LiveDrawableSlice,
  type LiveDrawableUvRect,
  type LiveWidgetPose,
  remapQuadUvsForSlice,
  uvRectCovers,
} from "./gpu/live-drawable-slice.ts";
import {
  encodeKeyMods,
  encodePointerMods,
  isAppleControlClick,
  MOD_ALT,
  MOD_PRIMARY,
  MOD_SHIFT,
} from "./pointer-modifiers.ts";
import { MultiTouchTracker } from "./touch-gesture.ts";
import { type CanvasClientDelegates, registerCanvasClientDelegates } from "./wasm/client-delegates.ts";
import type { VisibleWidget } from "./wasm/widget-types.ts";
import { isWidgetLiveEligible, LIVE_WIDGET_MAX_COUNT, LiveWidgetBudget } from "./widget-live-budget.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), "utf8");
}

function makeWidget(overrides: Partial<VisibleWidget> = {}): VisibleWidget {
  return {
    node_id: "w-1",
    bundle_id: "ai.chart",
    title: "Chart",
    html: "<div>chart</div>",
    html_hash: 123,
    state_json: "{}",
    snapshot_data_url: null,
    has_snapshot: false,
    summary: null,
    error_message: null,
    screen_x: 100,
    screen_y: 80,
    screen_width: 300,
    screen_height: 200,
    rotation_rad: 0,
    zoom: 1,
    is_selected: false,
    is_interacting: false,
    ...overrides,
  };
}

void describe("Web <-> iPad live widget slice, budget, and gesture parity", () => {
  void it("matches shared zoom bucket, hysteresis, and overscan constants with Rust canvas-client and iPad delegate", () => {
    const webSlice = readRepoFile("apps/canvas-web/src/lib/gpu/live-drawable-slice.ts");
    const rustSlice = readRepoFile("crates/canvas-client/src/live_widget_slice.rs");
    const ipadSlice = readRepoFile("apps/canvas-ipad/Sources/LiveWidgetSlice.swift");

    assert.match(webSlice, /SLICE_ZOOM_BUCKETS = \[1, 1\.5, 2, 3, 4, 6, 8, 12, 16, 24, 32\]/);
    assert.match(
      rustSlice,
      /SLICE_ZOOM_BUCKETS:\s*\[f64;\s*11\]\s*=\s*\[1\.0, 1\.5, 2\.0, 3\.0, 4\.0, 6\.0, 8\.0, 12\.0, 16\.0, 24\.0, 32\.0\]/,
    );
    assert.match(webSlice, /HYSTERESIS_RATIO = 0\.15/);
    assert.match(rustSlice, /HYSTERESIS_RATIO:\s*f64\s*=\s*0\.15/);
    assert.match(webSlice, /PROMOTE_THRESHOLD = 0\.85/);
    assert.match(rustSlice, /PROMOTE_THRESHOLD:\s*f64\s*=\s*0\.85/);
    assert.match(webSlice, /OVERSCAN_FRACTION = 0\.2/);
    assert.match(rustSlice, /OVERSCAN_FRACTION:\s*f64\s*=\s*0\.2/);
    assert.match(webSlice, /MAX_OVERSCAN_CSS_PX = 240/);
    assert.match(rustSlice, /MAX_OVERSCAN_PX:\s*f64\s*=\s*240\.0/);
    assert.match(webSlice, /MIN_OVERSCAN_CSS_PX = 48/);
    assert.match(rustSlice, /MIN_OVERSCAN_PX:\s*f64\s*=\s*48\.0/);
    // iPad delegates directly to Rust canvas-client via generated CanvasClientFFI.
    assert.match(ipadSlice, /CanvasClientFFI\.computeLiveWidgetSliceJson/);
    // Web delegates to Rust canvas-client at runtime when WASM is initialized.
    assert.match(webSlice, /computeLiveWidgetSliceJson/);
  });

  void it("matches Rust-verified golden slice and UV remap vectors across TS fallback and WASM delegate", async () => {
    interface GoldenSlice {
      world_w: number;
      world_h: number;
      crop_x: number;
      crop_y: number;
      host_w: number;
      host_h: number;
      raster_scale: number;
      uv_rect: LiveDrawableUvRect;
      is_full: boolean;
    }
    interface GoldenFixture {
      sliceCases: {
        name: string;
        request: {
          widget: LiveWidgetPose;
          viewport_w: number;
          viewport_h: number;
          dpr: number;
          camera_moving: boolean;
          previous: GoldenSlice | null;
          max_backing_edge_px: number | null;
        };
        expected: GoldenSlice;
      }[];
      uvRemapCases: {
        name: string;
        uv: LiveDrawableUvRect;
        expected: { u_min: number; v_min: number; u_max: number; v_max: number };
      }[];
    }

    const toTsSlice = (g: GoldenSlice): LiveDrawableSlice => ({
      worldW: g.world_w,
      worldH: g.world_h,
      cropX: g.crop_x,
      cropY: g.crop_y,
      hostCssW: g.host_w,
      hostCssH: g.host_h,
      rasterScale: g.raster_scale,
      uvRect: g.uv_rect,
      isFull: g.is_full,
    });

    const fixture = JSON.parse(
      readRepoFile("crates/canvas-client/tests/live_widget_slice_vectors.json"),
    ) as GoldenFixture;
    assert.ok(fixture.sliceCases.length >= 10);

    const assertAllVectors = (label: string): void => {
      for (const c of fixture.sliceCases) {
        const prev = c.request.previous ? toTsSlice(c.request.previous) : null;
        const actual = computeLiveDrawableSlice({
          widget: c.request.widget,
          viewportW: c.request.viewport_w,
          viewportH: c.request.viewport_h,
          dpr: c.request.dpr,
          cameraMoving: c.request.camera_moving,
          previous: prev,
          maxBackingEdgePx: c.request.max_backing_edge_px ?? undefined,
        });
        assert.equal(actual.worldW, c.expected.world_w, `${label}:${c.name}:worldW`);
        assert.equal(actual.worldH, c.expected.world_h, `${label}:${c.name}:worldH`);
        assert.equal(actual.cropX, c.expected.crop_x, `${label}:${c.name}:cropX`);
        assert.equal(actual.cropY, c.expected.crop_y, `${label}:${c.name}:cropY`);
        assert.equal(actual.hostCssW, c.expected.host_w, `${label}:${c.name}:hostCssW`);
        assert.equal(actual.hostCssH, c.expected.host_h, `${label}:${c.name}:hostCssH`);
        assert.ok(Math.abs(actual.rasterScale - c.expected.raster_scale) < 1e-12, `${label}:${c.name}:rasterScale`);
        assert.equal(actual.isFull, c.expected.is_full, `${label}:${c.name}:isFull`);
        assert.ok(Math.abs(actual.uvRect.u0 - c.expected.uv_rect.u0) < 1e-12, `${label}:${c.name}:u0`);
        assert.ok(Math.abs(actual.uvRect.v0 - c.expected.uv_rect.v0) < 1e-12, `${label}:${c.name}:v0`);
        assert.ok(Math.abs(actual.uvRect.u1 - c.expected.uv_rect.u1) < 1e-12, `${label}:${c.name}:u1`);
        assert.ok(Math.abs(actual.uvRect.v1 - c.expected.uv_rect.v1) < 1e-12, `${label}:${c.name}:v1`);
        if (c.name === "small_pan_reuses_previous") {
          assert.equal(actual, prev, `${label}:${c.name} must preserve previous reference identity`);
        }
      }
      for (const u of fixture.uvRemapCases) {
        const actual = remapQuadUvsForSlice(u.uv);
        assert.ok(Math.abs(actual.uMin - u.expected.u_min) < 1e-12, `${label}:${u.name}:uMin`);
        assert.ok(Math.abs(actual.vMin - u.expected.v_min) < 1e-12, `${label}:${u.name}:vMin`);
        assert.ok(Math.abs(actual.uMax - u.expected.u_max) < 1e-12, `${label}:${u.name}:uMax`);
        assert.ok(Math.abs(actual.vMax - u.expected.v_max) < 1e-12, `${label}:${u.name}:vMax`);
      }

      // Non-finite inputs must stay finite and match across TS fallback and Rust WASM.
      const nanSlice = computeLiveDrawableSlice({
        widget: {
          screen_x: Number.NaN,
          screen_y: 0,
          screen_width: 300,
          screen_height: 200,
          zoom: Number.NaN,
          rotation_rad: Number.NaN,
        },
        viewportW: Number.NaN,
        viewportH: 800,
        dpr: Number.NaN,
        cameraMoving: false,
        maxBackingEdgePx: Number.NaN,
      });
      assert.equal(nanSlice.worldW, 300, `${label}:nan:worldW`);
      assert.equal(nanSlice.hostCssW, 300, `${label}:nan:hostCssW`);
      assert.equal(nanSlice.rasterScale, 1, `${label}:nan:rasterScale`);
      assert.equal(nanSlice.isFull, true, `${label}:nan:isFull`);
      const nanUv = remapQuadUvsForSlice({ u0: Number.NaN, v0: 0, u1: Number.NaN, v1: 1 });
      assert.deepEqual(nanUv, { uMin: 0, vMin: 0, uMax: 1, vMax: 1 }, `${label}:nan:uv`);
    };

    assertAllVectors("ts-fallback");

    const wasmJs = resolve(REPO_ROOT, "crates/canvas-wasm/pkg/canvas_wasm.js");
    const wasmBin = resolve(REPO_ROOT, "crates/canvas-wasm/pkg/canvas_wasm_bg.wasm");
    if (!existsSync(wasmJs) || !existsSync(wasmBin)) return;
    const mod = (await import(pathToFileURL(wasmJs).href)) as CanvasClientDelegates & {
      default: (opts: { module_or_path: Uint8Array }) => Promise<unknown>;
    };
    await mod.default({ module_or_path: readFileSync(wasmBin) });
    try {
      registerCanvasClientDelegates(mod);
      assertAllVectors("wasm-delegate");
    } finally {
      registerCanvasClientDelegates({});
    }
  });

  void it("produces exact UV remapping and bounded backing size at deep zoom and rotation", () => {
    const deepPose: LiveWidgetPose = {
      screen_x: -1800,
      screen_y: -1200,
      screen_width: 4800,
      screen_height: 3200,
      zoom: 16,
      rotation_rad: 0.25,
    };
    const slice = computeLiveDrawableSlice({
      widget: deepPose,
      viewportW: 1024,
      viewportH: 768,
      dpr: 2,
      cameraMoving: false,
      maxBackingEdgePx: 3072,
    });
    assert.equal(slice.isFull, false);
    assert.ok(slice.hostCssW * 2 <= 3072 + 4, `backing width exceeded ceiling: ${slice.hostCssW * 2}`);
    assert.ok(slice.hostCssH * 2 <= 3072 + 4, `backing height exceeded ceiling: ${slice.hostCssH * 2}`);

    const remapped = remapQuadUvsForSlice(slice.uvRect);
    const sampleAtU0 = remapped.uMin + slice.uvRect.u0 * (remapped.uMax - remapped.uMin);
    const sampleAtU1 = remapped.uMin + slice.uvRect.u1 * (remapped.uMax - remapped.uMin);
    assert.ok(Math.abs(sampleAtU0) < 1e-6, `expected u0 -> 0, got ${sampleAtU0}`);
    assert.ok(Math.abs(sampleAtU1 - 1) < 1e-6, `expected u1 -> 1, got ${sampleAtU1}`);

    // Moving camera preserves previous slice while still covering visible viewport (zero mid-pan thrash).
    const pannedSlightly: LiveWidgetPose = { ...deepPose, screen_x: deepPose.screen_x + 12 };
    const reused = computeLiveDrawableSlice({
      widget: pannedSlightly,
      viewportW: 1024,
      viewportH: 768,
      dpr: 2,
      cameraMoving: true,
      previous: slice,
      maxBackingEdgePx: 3072,
    });
    assert.deepEqual(reused, slice);
    assert.equal(uvRectCovers(slice.uvRect, slice.uvRect), true);
  });

  void it("matches LOD promotion/eviction thresholds with iPad LiveWidgetTilePool and enforces untrusted/read-only safety", () => {
    const ipadPool = readRepoFile("apps/canvas-ipad/Sources/LiveWidgetTilePool.swift");
    assert.match(ipadPool, /promoteMinZoom\s*=\s*0\.45/);
    assert.match(ipadPool, /evictMinZoom\s*=\s*0\.38/);
    assert.match(ipadPool, /promoteMinW\s*=\s*140\.0/);
    assert.match(ipadPool, /promoteMinH\s*=\s*100\.0/);
    assert.match(ipadPool, /evictMinW\s*=\s*115\.0/);
    assert.match(ipadPool, /evictMinH\s*=\s*82\.0/);

    const none = new Set<string>();
    assert.equal(isWidgetLiveEligible(makeWidget({ zoom: 0.44 }), false, none, false), false);
    assert.equal(isWidgetLiveEligible(makeWidget({ zoom: 0.45 }), false, none, false), true);
    assert.equal(isWidgetLiveEligible(makeWidget({ zoom: 0.39 }), false, none, true), true);
    assert.equal(isWidgetLiveEligible(makeWidget({ zoom: 0.37 }), false, none, true), false);

    // Security & read-only parity invariants: app.frame, read-only, and resting untrusted widgets never auto-mount.
    assert.equal(isWidgetLiveEligible(makeWidget({ bundle_id: "app.frame" }), false, none, false), false);
    assert.equal(isWidgetLiveEligible(makeWidget(), true, none, false), false);
    assert.equal(isWidgetLiveEligible(makeWidget({ untrusted: true }), false, none, false), false);
    assert.equal(isWidgetLiveEligible(makeWidget({ untrusted: true, is_interacting: true }), false, none, false), true);

    const budget = new LiveWidgetBudget(LIVE_WIDGET_MAX_COUNT);
    const five = [1, 2, 3, 4, 5].map((n) => makeWidget({ node_id: `w-${n}` }));
    const res = budget.reconcile(five, "w-5", { readOnly: false, erroredIds: none });
    assert.equal(res.liveIds.size, LIVE_WIDGET_MAX_COUNT);
    assert.equal(res.liveIds.has("w-5"), true);
  });

  void it("preserves 2->1 finger multi-touch latch and Apple Ctrl+click modifier parity", () => {
    const tracker = new MultiTouchTracker();
    assert.equal(tracker.pointerDown(1, 100, 100), "single");
    assert.equal(tracker.pointerDown(2, 200, 100), "enter_multi");
    const move = tracker.pointerMove(2, 240, 100);
    assert.equal(move.kind, "transform");
    assert.equal(move.delta.dx, 20);
    assert.ok(Math.abs(move.delta.scale - 1.4) < 1e-6);
    // Dropping from 2->1 finger stays latched so the remaining finger cannot inject an accidental drag/ink dot.
    assert.equal(tracker.pointerEnd(2), "ignore");
    assert.equal(tracker.pointerMove(1, 150, 120).kind, "ignore");
    assert.equal(tracker.pointerEnd(1), "ignore");
    assert.equal(tracker.hasActiveTouch(), false);
    assert.equal(tracker.pointerDown(3, 50, 50), "single");

    // Apple Ctrl+click stays reserved for context menu (never deep-select); non-Apple Ctrl triggers deep-select.
    const ctrlOnly = { metaKey: false, ctrlKey: true, shiftKey: false, altKey: false };
    assert.equal(isAppleControlClick({ ...ctrlOnly, button: 0 }, true), true);
    assert.equal(encodePointerMods(ctrlOnly, true), 0);
    assert.equal(encodePointerMods(ctrlOnly, false), MOD_PRIMARY);
    assert.equal(
      encodeKeyMods({ metaKey: true, ctrlKey: false, shiftKey: true, altKey: true }),
      MOD_PRIMARY | MOD_SHIFT | MOD_ALT,
    );
  });
});
