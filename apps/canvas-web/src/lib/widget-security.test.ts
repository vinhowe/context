import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { makeWidget, makeWidgetControllerHarness } from "./test-fixtures.ts";
import { isSafeImageDataUrl } from "./wasm/widget-types.ts";
import { isWidgetLiveEligible, LiveWidgetBudget } from "./widget-live-budget.ts";
import { sanitizeRestingWidgetHtml } from "./widget-srcdoc.ts";

const makeGuestWidget = (overrides?: Parameters<typeof makeWidget>[1]) =>
  makeWidget("w-guest-1", {
    bundle_id: "ai.widget",
    title: "Guest Widget",
    html: "<div>hello</div>",
    summary: "Guest summary",
    screen_height: 240,
    untrusted: true,
    ...overrides,
  });

void describe("widget security invariants", () => {
  void it("never runs same-origin raster capture on untrusted widgets and falls back to synthetic SVG snapshot", () => {
    const untrusted = makeGuestWidget({ untrusted: true, is_interacting: false });
    const rasterCalls: string[] = [];
    const { ctrl, commits } = makeWidgetControllerHarness([untrusted], {
      beginAt: () => untrusted.node_id,
      extra: {
        captureRasterSnapshot: (req) => {
          rasterCalls.push(req.nodeId);
          return Promise.resolve("data:image/png;base64,iVBORw0KGgo=");
        },
      },
    });

    ctrl.refresh();
    assert.equal(rasterCalls.length, 0);

    ctrl.activateAt(150, 150);
    ctrl.deactivate();
    assert.equal(rasterCalls.length, 0);
    assert.equal(commits.length, 1);
    assert.ok(commits[0]?.snapshotDataUrl?.startsWith("data:image/svg+xml"));
  });

  void it("requires explicit click-to-run before mounting untrusted widgets in LiveWidgetBudget", () => {
    const restingUntrusted = makeGuestWidget({ untrusted: true, is_interacting: false });
    const activeUntrusted = makeGuestWidget({ untrusted: true, is_interacting: true });
    const restingTrusted = makeGuestWidget({ node_id: "w-owner", untrusted: false, is_interacting: false });

    assert.equal(isWidgetLiveEligible(restingUntrusted, false, new Set()), false);
    assert.equal(isWidgetLiveEligible(activeUntrusted, false, new Set()), true);
    assert.equal(isWidgetLiveEligible(restingTrusted, false, new Set()), true);

    const budget = new LiveWidgetBudget();
    const res1 = budget.reconcile([restingUntrusted, restingTrusted], null, { readOnly: false, erroredIds: new Set() });
    assert.equal(res1.liveIds.has(restingUntrusted.node_id), false);
    assert.equal(res1.liveIds.has(restingTrusted.node_id), true);

    const res2 = budget.reconcile([activeUntrusted, restingTrusted], activeUntrusted.node_id, {
      readOnly: false,
      erroredIds: new Set(),
    });
    assert.equal(res2.liveIds.has(activeUntrusted.node_id), true);
  });

  void it("strips nested obfuscated script/event/SVG payloads in sanitizeRestingWidgetHtml", () => {
    const nested =
      "<scr<script>ipt>alert(1)</scr</script>ipt>" +
      '<img src="x" on<script></script>error="alert(2)">' +
      '<svg onload="alert(3)"><foreignObject>bad</foreignObject></svg>' +
      '<a href="data:text/html,<script>alert(4)</script>">click</a>' +
      "<p>clean</p>";
    const out = sanitizeRestingWidgetHtml(nested);
    const lower = out.toLowerCase();
    assert.ok(!lower.includes("<script"));
    assert.ok(!lower.includes("onerror"));
    assert.ok(!lower.includes("onload"));
    assert.ok(!lower.includes("<svg"));
    assert.ok(!lower.includes("data:text/html"));
    assert.ok(out.includes("<p>clean</p>"));
  });

  void it("rejects XML namespace-prefixed SVG tags and xmlns: declarations in isSafeImageDataUrl", () => {
    assert.equal(
      isSafeImageDataUrl(
        "data:image/svg+xml,<svg xmlns:s='http://www.w3.org/2000/svg'><s:script>alert(1)</s:script></svg>",
      ),
      false,
    );
    assert.equal(isSafeImageDataUrl("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>"), true);
  });
});
