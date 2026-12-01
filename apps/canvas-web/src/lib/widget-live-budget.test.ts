import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { VisibleWidget } from "./wasm/widget-types.ts";
import { isWidgetLiveEligible, LIVE_WIDGET_MAX_COUNT, LiveWidgetBudget } from "./widget-live-budget.ts";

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
});
