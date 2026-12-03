import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { VisibleWidget } from "./wasm/widget-types.ts";
import {
  isWidgetLiveEligible,
  LIVE_WIDGET_MAX_COUNT,
  LiveWidgetBudget,
  parseWidgetWheelMessage,
  projectWidgetPointToCanvas,
  unscaleWidgetWheelDeltas,
} from "./widget-live-budget.ts";
import { createWidgetController, type WidgetViewState } from "./widget-session.ts";
import { buildWidgetSrcdoc } from "./widget-srcdoc.ts";

function makeWidget(id: string, overrides?: Partial<VisibleWidget>): VisibleWidget {
  return {
    node_id: id,
    bundle_id: "demo.widget",
    title: id,
    html: "<div>hi</div>",
    state_json: "{}",
    snapshot_data_url: null,
    summary: null,
    error_message: null,
    screen_x: 0,
    screen_y: 0,
    screen_width: 320,
    screen_height: 220,
    rotation_rad: 0,
    zoom: 1,
    is_selected: false,
    is_interacting: false,
    ...overrides,
  };
}

void describe("LiveWidgetBudget LRU & eligibility", () => {
  void it("gates live mounting on zoom, size, bundle type, error state, and readOnly", () => {
    const emptyErrors = new Set<string>();
    assert.equal(isWidgetLiveEligible(makeWidget("ok"), false, emptyErrors), true);
    assert.equal(isWidgetLiveEligible(makeWidget("ro"), true, emptyErrors), false);
    assert.equal(isWidgetLiveEligible(makeWidget("frame", { bundle_id: "app.frame" }), false, emptyErrors), false);
    assert.equal(isWidgetLiveEligible(makeWidget("tiny", { zoom: 0.3 }), false, emptyErrors), false);
    assert.equal(isWidgetLiveEligible(makeWidget("small", { screen_width: 120 }), false, emptyErrors), false);
    assert.equal(isWidgetLiveEligible(makeWidget("err", { error_message: "boom" }), false, emptyErrors), false);
    assert.equal(isWidgetLiveEligible(makeWidget("e2"), false, new Set(["e2"])), false);
    // Explicitly interacting widgets stay mounted even when zoomed out.
    assert.equal(
      isWidgetLiveEligible(makeWidget("act", { zoom: 0.25, is_interacting: true }), false, emptyErrors),
      true,
    );
  });

  void it("caps live widgets at LRU maxCount, avoids thrashing, and promotes selected/touched widgets", () => {
    const budget = new LiveWidgetBudget(LIVE_WIDGET_MAX_COUNT);
    const opts = { readOnly: false, erroredIds: new Set<string>() };
    const widgets = [
      makeWidget("w1", { screen_width: 400, screen_height: 300 }),
      makeWidget("w2", { screen_width: 380, screen_height: 280 }),
      makeWidget("w3", { screen_width: 360, screen_height: 260 }),
      makeWidget("w4", { screen_width: 340, screen_height: 240 }),
      makeWidget("w5", { screen_width: 300, screen_height: 200 }),
    ];

    const r1 = budget.reconcile(widgets, null, opts);
    assert.deepEqual([...r1.liveIds], ["w1", "w2", "w3", "w4"]);
    assert.deepEqual(r1.evictedIds, []);

    // Touch w1 so w2 becomes oldest, then select w5 -> w2 is evicted, w1 stays warm.
    budget.touch("w1");
    const r2 = budget.reconcile(
      widgets.map((w) => (w.node_id === "w5" ? { ...w, is_selected: true } : w)),
      null,
      opts,
    );
    assert.deepEqual([...r2.liveIds], ["w3", "w4", "w1", "w5"]);
    assert.deepEqual(r2.evictedIds, ["w2"]);

    // Zooming out evicts all resting widgets cleanly.
    const r3 = budget.reconcile(
      widgets.map((w) => ({ ...w, zoom: 0.3 })),
      null,
      opts,
    );
    assert.equal(r3.liveIds.size, 0);
    assert.deepEqual(r3.evictedIds.sort(), ["w1", "w3", "w4", "w5"]);
  });

  void it("applies LOD zoom hysteresis (promote >=0.45, evict <0.38) to prevent boundary thrashing", () => {
    const budget = new LiveWidgetBudget(LIVE_WIDGET_MAX_COUNT);
    const opts = { readOnly: false, erroredIds: new Set<string>() };
    const w = (zoom: number) => [makeWidget("w1", { zoom, screen_width: 480 * zoom, screen_height: 340 * zoom })];

    // Below 0.45 does not mount
    assert.equal(budget.reconcile(w(0.42), null, opts).liveIds.size, 0);
    // Above 0.45 mounts
    assert.equal(budget.reconcile(w(0.46), null, opts).liveIds.has("w1"), true);
    // Dipping into hysteresis band (0.40) stays mounted without eviction
    const mid = budget.reconcile(w(0.4), null, opts);
    assert.equal(mid.liveIds.has("w1"), true);
    assert.deepEqual(mid.evictedIds, []);
    // Dropping below 0.38 evicts cleanly
    const low = budget.reconcile(w(0.35), null, opts);
    assert.equal(low.liveIds.size, 0);
    assert.deepEqual(low.evictedIds, ["w1"]);
    // Nudging back to 0.42 does not re-mount until >= 0.45
    assert.equal(budget.reconcile(w(0.42), null, opts).liveIds.size, 0);
  });

  void it("parses widgetWheel payloads strictly and projects zoomed/rotated coordinates to canvas space", () => {
    assert.deepEqual(
      parseWidgetWheelMessage({
        type: "widgetWheel",
        x: 100,
        y: 50,
        dx: 0,
        dy: -12,
        mode: 0,
        ctrl: true,
        meta: false,
        shift: false,
      }),
      { x: 100, y: 50, dx: 0, dy: -12, mode: 0, ctrl: true, meta: false, shift: false },
    );
    assert.equal(parseWidgetWheelMessage({ type: "widgetWheel", x: Number.NaN, y: 0, dx: 0, dy: 0 }), null);
    assert.equal(parseWidgetWheelMessage({ type: "ready" }), null);

    // 2x zoomed unrotated widget at (100, 200): local (50, 25) -> canvas (200, 250).
    const unrot = projectWidgetPointToCanvas(
      { screen_x: 100, screen_y: 200, screen_width: 400, screen_height: 200, zoom: 2, rotation_rad: 0 },
      50,
      25,
    );
    assert.deepEqual(unrot, { x: 200, y: 250 });

    // 90deg rotated widget centered at (150, 150) (size 100x100, zoom 1): top-center local (50, 0) -> right-center (200, 150).
    const rot = projectWidgetPointToCanvas(
      { screen_x: 100, screen_y: 100, screen_width: 100, screen_height: 100, zoom: 1, rotation_rad: Math.PI / 2 },
      50,
      0,
    );
    assert.ok(Math.abs(rot.x - 200) < 1e-6);
    assert.ok(Math.abs(rot.y - 150) < 1e-6);

    // Bootstrap wires bubble-phase defaultPrevented wheel arbitration after DOMContentLoaded.
    const doc = buildWidgetSrcdoc({ html: "<div>map</div>", stateJson: "{}", widgetId: "w1" });
    assert.ok(doc.includes("if(ev.defaultPrevented)return;"));
    assert.ok(doc.includes("setTimeout(attachWheelFallback,0)"));

    // Blink divides DOM_DELTA_PIXEL (mode 0) wheel deltas inside CSS-zoomed iframes by cssZoom; undo it cleanly.
    const pixelWheel = { x: 10, y: 20, dx: 5, dy: -15, mode: 0, ctrl: true, meta: false, shift: false };
    assert.deepEqual(unscaleWidgetWheelDeltas(pixelWheel, 8), { ...pixelWheel, dx: 40, dy: -120 });
    assert.equal(unscaleWidgetWheelDeltas(pixelWheel, 1), pixelWheel);
    // Line/page delta modes (mode 1/2) are not pixel-scaled and stay untouched.
    const lineWheel = { ...pixelWheel, mode: 1 };
    assert.equal(unscaleWidgetWheelDeltas(lineWheel, 8), lineWheel);
  });

  void it("supports metadata-only VisibleWidget (html_hash + has_snapshot) with lazy readWidgetHtml", () => {
    const budget = new LiveWidgetBudget(4);
    const metaWidget: VisibleWidget = makeWidget("w-meta", {
      html: null,
      html_hash: 424242,
      snapshot_data_url: null,
      has_snapshot: false,
    });
    const res = budget.reconcile([metaWidget], null, { readOnly: false, erroredIds: new Set() });
    assert.equal(res.liveIds.has("w-meta"), true);

    const capturedHtml: string[] = [];
    let htmlReads = 0;
    let latestView: WidgetViewState | null = null;
    const ctrl = createWidgetController({
      readVisibleWidgets: () => [
        metaWidget,
        { ...metaWidget, node_id: "w-snapped", html_hash: 999, has_snapshot: true },
      ],
      readActiveWidgetSession: () => null,
      readWidgetHtml: (id) => {
        htmlReads += 1;
        return id === "w-meta" ? "<div>lazy-body</div>" : null;
      },
      beginWidgetInteractionAt: () => null,
      endWidgetInteraction: () => undefined,
      updateWidgetState: () => true,
      updateWidgetRuntime: () => true,
      captureRasterSnapshot: (req) => {
        capturedHtml.push(req.html);
        return Promise.resolve("data:image/png;base64,AQID");
      },
      onWidgetsUpdated: (view) => {
        latestView = view;
      },
      onCommitUi: () => undefined,
    });

    ctrl.refresh();
    assert.equal(latestView!.liveIds.has("w-meta"), true);
    assert.equal(latestView!.liveIds.has("w-snapped"), true);
    assert.equal(htmlReads, 1);
    assert.deepEqual(capturedHtml, ["<div>lazy-body</div>"]);
  });
});
