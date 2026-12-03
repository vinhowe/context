import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { VisibleWidget, WidgetRuntimeCommit } from "./wasm/widget-types.ts";
import { createWidgetController, widgetRequiresLiveCapture } from "./widget-session.ts";

function makeWebglWidget(overrides: Partial<VisibleWidget> = {}): VisibleWidget {
  return {
    node_id: "w_gl",
    bundle_id: "ai.webgl",
    title: "Black Hole",
    html: '<canvas id="c"></canvas><script>draw()</script>',
    html_hash: 12345,
    state_json: "{}",
    summary: null,
    snapshot_data_url: null,
    has_snapshot: false,
    error_message: null,
    screen_x: 40,
    screen_y: 40,
    screen_width: 640,
    screen_height: 480,
    rotation_rad: 0,
    zoom: 1,
    is_interacting: false,
    is_selected: false,
    is_paused: false,
    untrusted: false,
    ...overrides,
  };
}

void describe("widget snapshot capture and zoom-out eviction", () => {
  void it("detects canvas/script widgets and never poisons them with scriptless resting captures", async () => {
    assert.equal(widgetRequiresLiveCapture("<canvas></canvas>"), true);
    assert.equal(widgetRequiresLiveCapture("<SCRIPT>render()</SCRIPT>"), true);
    assert.equal(widgetRequiresLiveCapture("<div><svg></svg></div>"), false);

    let zoom = 1;
    let liveReady = false;
    const offscreenCalls: string[] = [];
    const liveCalls: string[] = [];
    const committed: WidgetRuntimeCommit[] = [];
    const widget = makeWebglWidget({ node_id: "w_gl" });

    const ctrl = createWidgetController({
      readVisibleWidgets: () => [{ ...widget, zoom, screen_width: 640 * zoom, screen_height: 480 * zoom }],
      readActiveWidgetSession: () => null,
      beginWidgetInteractionAt: () => null,
      endWidgetInteraction: () => undefined,
      updateWidgetState: () => true,
      updateWidgetRuntime: (commit) => {
        committed.push(commit);
        if (commit.snapshotDataUrl) {
          widget.snapshot_data_url = commit.snapshotDataUrl;
          widget.has_snapshot = true;
        }
        return true;
      },
      captureLiveSnapshot: (id) => {
        liveCalls.push(id);
        return liveReady ? Promise.resolve("data:image/webp;base64,UklGRkY8A") : null;
      },
      captureRasterSnapshot: (req) => {
        offscreenCalls.push(req.nodeId);
        return Promise.resolve("data:image/png;base64,iVBORw0KGgo=");
      },
      onWidgetsUpdated: () => undefined,
      onCommitUi: () => undefined,
    });

    // Initial mount while texture not yet ready: must NOT fall back to scriptless black-canvas capture.
    ctrl.refresh();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    assert.deepEqual(offscreenCalls, []);
    assert.equal(committed.length, 0);

    // Even if dirty and cropped (live snapshot returns null) on eviction, must NOT overwrite with scriptless capture.
    ctrl.handleSandboxMessage("w_gl", { type: "widgetState", state: { spin: 0.9 } });
    zoom = 0.25;
    ctrl.refresh();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    assert.deepEqual(offscreenCalls, []);

    // Zoom back in -> live texture becomes ready -> zoom out WITHOUT widgetState dirty flag:
    // eviction MUST capture the live rendered GPU frame automatically.
    zoom = 1;
    liveReady = true;
    ctrl.refresh();
    zoom = 0.25;
    ctrl.refresh();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    assert.deepEqual(offscreenCalls, []);
    assert.equal(committed.at(-1)?.snapshotDataUrl, "data:image/webp;base64,UklGRkY8A");
    assert.ok(liveCalls.includes("w_gl"));
  });

  void it("captures missing live snapshots on idle without waiting for eviction or duplicating in-flight work", async () => {
    let liveReady = false;
    const committed: WidgetRuntimeCommit[] = [];
    const widget = makeWebglWidget({ node_id: "w_idle" });

    const ctrl = createWidgetController({
      readVisibleWidgets: () => [widget],
      readActiveWidgetSession: () => null,
      beginWidgetInteractionAt: () => null,
      endWidgetInteraction: () => undefined,
      updateWidgetState: () => true,
      updateWidgetRuntime: (commit) => {
        committed.push(commit);
        return true;
      },
      captureLiveSnapshot: () => (liveReady ? Promise.resolve("data:image/webp;base64,UklGRkY8A") : null),
      captureRasterSnapshot: () => Promise.resolve("data:image/png;base64,iVBORw0KGgo="),
      onWidgetsUpdated: () => undefined,
      onCommitUi: () => undefined,
    });

    ctrl.refresh();
    liveReady = true;
    ctrl.noteIdle();
    ctrl.noteIdle();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    assert.equal(committed.length, 1);
    assert.equal(committed[0]?.snapshotDataUrl, "data:image/webp;base64,UklGRkY8A");
  });
});
