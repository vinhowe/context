import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { flushMicrotasks, makeWidget, makeWidgetControllerHarness } from "./test-fixtures.ts";
import { hasWidgetSnapshot, type VisibleWidget } from "./wasm/widget-types.ts";
import { widgetRequiresLiveCapture } from "./widget-session.ts";

const makeWebglWidget = (overrides: Partial<VisibleWidget> = {}): VisibleWidget =>
  makeWidget("w_gl", {
    bundle_id: "ai.webgl",
    title: "Black Hole",
    html: '<canvas id="c"></canvas><script>draw()</script>',
    html_hash: 12345,
    has_snapshot: false,
    screen_x: 40,
    screen_y: 40,
    screen_width: 640,
    screen_height: 480,
    is_paused: false,
    untrusted: false,
    ...overrides,
  });

void describe("widget snapshot capture and zoom-out eviction", () => {
  void it("detects canvas/script widgets and never poisons them with scriptless resting captures", async () => {
    assert.equal(widgetRequiresLiveCapture("<canvas></canvas>"), true);
    assert.equal(widgetRequiresLiveCapture("<SCRIPT>render()</SCRIPT>"), true);
    assert.equal(widgetRequiresLiveCapture("<div><svg></svg></div>"), false);

    let zoom = 1;
    let liveReady = false;
    const offscreenCalls: string[] = [];
    const liveCalls: string[] = [];
    const widget = makeWebglWidget({ node_id: "w_gl" });

    const { ctrl, commits, widgets } = makeWidgetControllerHarness([widget], {
      extra: {
        readVisibleWidgets: () => {
          const w = widgets.get("w_gl")!;
          return [{ ...w, zoom, screen_width: 640 * zoom, screen_height: 480 * zoom }];
        },
        captureLiveSnapshot: (id) => {
          liveCalls.push(id);
          return liveReady ? Promise.resolve("data:image/webp;base64,UklGRkY8A") : null;
        },
        captureRasterSnapshot: (req) => {
          offscreenCalls.push(req.nodeId);
          return Promise.resolve("data:image/png;base64,iVBORw0KGgo=");
        },
      },
    });

    // Initial mount while texture not yet ready: must NOT fall back to scriptless black-canvas capture.
    ctrl.refresh();
    await flushMicrotasks(4);
    assert.deepEqual(offscreenCalls, []);
    assert.equal(commits.length, 0);

    // Even if dirty and cropped (live snapshot returns null) on eviction, must NOT overwrite with scriptless capture.
    ctrl.handleSandboxMessage("w_gl", { type: "widgetState", state: { spin: 0.9 } });
    zoom = 0.25;
    ctrl.refresh();
    await flushMicrotasks(4);
    assert.deepEqual(offscreenCalls, []);

    // Zoom back in -> live texture becomes ready -> zoom out WITHOUT widgetState dirty flag:
    // eviction MUST capture the live rendered GPU frame automatically.
    zoom = 1;
    liveReady = true;
    ctrl.refresh();
    zoom = 0.25;
    ctrl.refresh();
    await flushMicrotasks(4);
    assert.deepEqual(offscreenCalls, []);
    assert.equal(commits.at(-1)?.snapshotDataUrl, "data:image/webp;base64,UklGRkY8A");
    assert.ok(liveCalls.includes("w_gl"));
  });

  void it("captures missing live snapshots on idle without waiting for eviction or duplicating in-flight work", async () => {
    let liveReady = false;
    const { ctrl, commits } = makeWidgetControllerHarness([makeWebglWidget({ node_id: "w_idle" })], {
      extra: {
        captureLiveSnapshot: () => (liveReady ? Promise.resolve("data:image/webp;base64,UklGRkY8A") : null),
        captureRasterSnapshot: () => Promise.resolve("data:image/png;base64,iVBORw0KGgo="),
      },
    });

    ctrl.refresh();
    liveReady = true;
    ctrl.noteIdle();
    ctrl.noteIdle();
    await flushMicrotasks(4);
    assert.equal(commits.length, 1);
    assert.equal(commits[0]?.snapshotDataUrl, "data:image/webp;base64,UklGRkY8A");
  });

  void it("upgrades synthetic SVG placeholders to WebP on idle and preserves existing WebP snapshots on deactivate", async () => {
    const svgSnap = "data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E";
    const webpSnap = "data:image/webp;base64,UklGRkY8A";
    assert.equal(hasWidgetSnapshot({ has_snapshot: false, snapshot_data_url: svgSnap }), false);
    assert.equal(hasWidgetSnapshot({ has_snapshot: false, snapshot_data_url: webpSnap }), true);

    let canLiveCapture = true;
    const { ctrl, commits, widgets } = makeWidgetControllerHarness(
      [makeWebglWidget({ node_id: "w_bh", snapshot_data_url: svgSnap, has_snapshot: false })],
      {
        beginAt: () => "w_bh",
        extra: {
          captureLiveSnapshot: () => (canLiveCapture ? Promise.resolve(webpSnap) : null),
        },
      },
    );

    // Synthetic SVG placeholder gets upgraded to WebP on idle.
    ctrl.refresh();
    ctrl.noteIdle();
    await flushMicrotasks(4);
    assert.equal(commits.length, 1);
    assert.equal(widgets.get("w_bh")?.snapshot_data_url, webpSnap);

    // Activating & deactivating without live capture must NOT overwrite the existing WebP with a synthetic SVG.
    canLiveCapture = false;
    assert.equal(ctrl.activateAt(100, 100), true);
    ctrl.deactivate();
    assert.equal(commits.length, 1);
    assert.equal(widgets.get("w_bh")?.snapshot_data_url, webpSnap);
  });
});
