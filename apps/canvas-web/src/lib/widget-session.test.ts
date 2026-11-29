import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isSafeImageDataUrl,
  parseActiveWidgetSession,
  parseVisibleWidgets,
  parseWidgetPostMessage,
  type VisibleWidget,
  type WidgetRuntimeCommit,
} from "./wasm/widget-types.ts";
import {
  buildWidgetSrcdoc,
  createWidgetController,
  createWidgetWatchdog,
  formatWidgetStatePreview,
  parseWidgetStateJson,
  synthesizeWidgetSnapshotDataUrl,
  WIDGET_CSP,
} from "./widget-session.ts";

function makeWidget(overrides: Partial<VisibleWidget> = {}): VisibleWidget {
  return {
    node_id: "widget-1",
    bundle_id: "ai.timer",
    title: "Focus Timer",
    html: "<div>25:00</div>",
    state_json: '{"minutes":25}',
    snapshot_data_url: null,
    summary: "25m remaining",
    error_message: null,
    screen_x: 100,
    screen_y: 120,
    screen_width: 300,
    screen_height: 200,
    rotation_rad: 0,
    zoom: 1,
    is_selected: false,
    is_interacting: false,
    ...overrides,
  };
}

void describe("isSafeImageDataUrl", () => {
  void it("accepts safe raster and inline SVG data URLs and rejects XSS/script/oversized payloads", () => {
    assert.equal(isSafeImageDataUrl("data:image/png;base64,iVBORw0KGgo="), true);
    assert.equal(isSafeImageDataUrl("data:image/jpeg;base64,/9j/4AAQSkZJRg=="), true);
    assert.equal(isSafeImageDataUrl("data:image/webp;base64,UklGRh4AAABXRUJQ"), true);
    assert.equal(isSafeImageDataUrl("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>"), true);
    assert.equal(isSafeImageDataUrl("data:image/svg+xml;charset=utf-8,%3Csvg%20version%3D%221.1%22/%3E"), true);
    assert.equal(
      isSafeImageDataUrl("data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http://www.w3.org/2000/svg%22/%3E"),
      true,
    );

    assert.equal(isSafeImageDataUrl(""), false);
    assert.equal(isSafeImageDataUrl("javascript:alert(1)"), false);
    assert.equal(isSafeImageDataUrl("https://evil.example/a.png"), false);
    assert.equal(isSafeImageDataUrl("data:text/html,<p>hi</p>"), false);
    assert.equal(isSafeImageDataUrl("data:image/svg+xml,<svg><script>alert(1)</script></svg>"), false);
    assert.equal(
      isSafeImageDataUrl("data:image/svg+xml;base64,PHN2Zz48c2NyaXB0PmFsZXJ0KDEpPC9zY3JpcHQ+PC9zdmc+"),
      false,
    );
    assert.equal(
      isSafeImageDataUrl("data:image/svg+xml;charset=utf-8; base64,PHN2Zz48c2NyaXB0PmFsZXJ0KDEpPC9zY3JpcHQ+PC9zdmc+"),
      false,
    );
    assert.equal(isSafeImageDataUrl("data:image/svg+xml; base64,PHN2Zz4="), false);
    assert.equal(isSafeImageDataUrl("data:image/svg+xml;charset=utf-8;base64 ,PHN2Zz4="), false);
    assert.equal(isSafeImageDataUrl("data:image/svg+xml,%3Cscript%3Ealert(1)%3C/script%3E"), false);
    assert.equal(isSafeImageDataUrl("data:image/svg+xml,%253Cscript%253Ealert(1)%253C/script%253E"), false);
    assert.equal(isSafeImageDataUrl("data:image/svg+xml,<svg onload=alert(1)/>"), false);
    assert.equal(isSafeImageDataUrl("data:image/svg+xml;charset=utf-8,%3Csvg%20onClick%20%3D%20alert(1)%3E"), false);
    assert.equal(
      isSafeImageDataUrl("data:image/svg+xml,<svg><foreignObject><body>hi</body></foreignObject></svg>"),
      false,
    );
    assert.equal(isSafeImageDataUrl("data:image/svg+xml,<svg><a href='JAVASCRIPT:alert(1)'/></svg>"), false);
    assert.equal(isSafeImageDataUrl("data:image/svg+xml,<svg><a href='&#x6a;avascript:alert(1)'/></svg>"), false);
    assert.equal(
      isSafeImageDataUrl("data:image/svg+xml,<svg><use href='data:image/svg+xml;base64,PHN2Zz4='/></svg>"),
      false,
    );
    assert.equal(
      isSafeImageDataUrl("data:image/svg+xml,<svg><rect><set attributeName='onmouseover' to='alert(1)'/></rect></svg>"),
      false,
    );
    assert.equal(
      isSafeImageDataUrl(
        "data:image/svg+xml,<svg><rect><animate attributeName='href' to='javascript:alert(1)'/></rect></svg>",
      ),
      false,
    );
    assert.equal(isSafeImageDataUrl(`data:image/png;base64,${"A".repeat(512 * 1024 + 1)}`), false);
  });
});

void describe("parseWidgetPostMessage", () => {
  void it("accepts valid ready, widgetState, state, snapshot, and error messages", () => {
    assert.deepEqual(parseWidgetPostMessage({ type: "ready" }), { type: "ready" });
    assert.deepEqual(parseWidgetPostMessage({ type: "widgetState", state: { count: 2 }, summary: "  2 items  " }), {
      type: "widgetState",
      stateJson: '{"count":2}',
      summary: "2 items",
    });
    assert.deepEqual(parseWidgetPostMessage({ type: "state", stateJson: '{"ok":true}' }), {
      type: "widgetState",
      stateJson: '{"ok":true}',
      summary: undefined,
    });
    assert.deepEqual(parseWidgetPostMessage({ type: "snapshot", dataUrl: "data:image/png;base64,iVBORw0KGgo=" }), {
      type: "snapshot",
      dataUrl: "data:image/png;base64,iVBORw0KGgo=",
    });
    assert.deepEqual(parseWidgetPostMessage({ type: "error", message: "ReferenceError: boom" }), {
      type: "error",
      message: "ReferenceError: boom",
    });
  });

  void it("rejects malformed payloads, unknown types, invalid JSON, and unsafe snapshot URLs", () => {
    assert.equal(parseWidgetPostMessage(null), null);
    assert.equal(parseWidgetPostMessage("ready"), null);
    assert.equal(parseWidgetPostMessage(["ready"]), null);
    assert.equal(parseWidgetPostMessage({ type: "navigate", url: "https://example.com" }), null);
    assert.equal(parseWidgetPostMessage({ type: "widgetState" }), null);
    assert.equal(parseWidgetPostMessage({ type: "widgetState", stateJson: "{broken" }), null);
    assert.equal(parseWidgetPostMessage({ type: "widgetState", state: () => 1 }), null);
    assert.equal(parseWidgetPostMessage({ type: "snapshot", dataUrl: "javascript:alert(1)" }), null);
    assert.equal(
      parseWidgetPostMessage({ type: "snapshot", dataUrl: "data:image/svg+xml,<svg><script>x</script></svg>" }),
      null,
    );
  });
});

void describe("visible widget boundary parsers", () => {
  void it("validates VisibleWidget arrays and active sessions from unknown JSON", () => {
    const valid = makeWidget({ is_interacting: true });
    assert.equal(parseVisibleWidgets("bad").length, 0);
    assert.equal(parseVisibleWidgets([valid, { node_id: "broken" }]).length, 1);
    assert.deepEqual(parseActiveWidgetSession(valid), valid);
    assert.equal(parseActiveWidgetSession(null), null);
    assert.equal(parseActiveWidgetSession({ node_id: 123 }), null);
  });
});

void describe("buildWidgetSrcdoc & synthesizeWidgetSnapshotDataUrl", () => {
  void it("locks down CSP, escapes inline state, and wires error/state bridge", () => {
    const doc = buildWidgetSrcdoc({
      widgetId: "w-1",
      title: "Timer <script>",
      html: "<div>ok</div>",
      stateJson: '{"note":"</script><script>alert(1)</script>"}',
    });
    assert.ok(doc.includes(WIDGET_CSP));
    assert.ok(doc.includes("default-src 'none'"));
    assert.ok(doc.includes("window.__WIDGET_STATE__"));
    assert.ok(doc.includes("onStateUpdate:"));
    assert.ok(doc.includes('"widgetStateUpdate"'));
    assert.ok(doc.includes('window.addEventListener("error"'));
    assert.ok(doc.includes('window.addEventListener("unhandledrejection"'));
    assert.ok(doc.includes("\\u003c/script\\u003e"));
    assert.ok(doc.includes("Timer &lt;script&gt;"));
    assert.deepEqual(parseWidgetStateJson('{"count":5}'), { value: { count: 5 } });
    assert.equal(parseWidgetStateJson("{bad"), null);
  });

  void it("synthesizes a safe script-free SVG snapshot and formats concise state previews", () => {
    assert.equal(formatWidgetStatePreview('{"a":1,"b":"hi","c":true,"d":4}'), "a=1, b=hi, c=true");
    assert.equal(formatWidgetStatePreview("{bad"), "");
    const url = synthesizeWidgetSnapshotDataUrl({
      title: "Alice's Poll <1>",
      summary: "Bob's summary",
      stateJson: '{"votes":4}',
    });
    assert.equal(isSafeImageDataUrl(url), true);
    assert.equal(decodeURIComponent(url).includes("<script"), false);
  });
});

void describe("createWidgetController & blast-radius isolation", () => {
  void it("supports activate -> widgetState sync -> deactivate cached snapshot lifecycle", () => {
    const widgets = new Map<string, VisibleWidget>([["w1", makeWidget({ node_id: "w1" })]]);
    let activeId: string | null = null;
    const commits: WidgetRuntimeCommit[] = [];
    let latestNonce = 0;

    const ctrl = createWidgetController({
      readVisibleWidgets: () => [...widgets.values()],
      readActiveWidgetSession: () => {
        if (!activeId) return null;
        const w = widgets.get(activeId);
        return w ? { ...w, is_interacting: true } : null;
      },
      beginWidgetInteractionAt: (sx) => {
        if (sx < 50) return null;
        activeId = "w1";
        const w = widgets.get("w1");
        if (!w) return null;
        const next = { ...w, is_interacting: true };
        widgets.set("w1", next);
        return next;
      },
      endWidgetInteraction: () => {
        if (activeId) {
          const w = widgets.get(activeId);
          if (w) widgets.set(activeId, { ...w, is_interacting: false });
        }
        activeId = null;
      },
      updateWidgetState: (nodeId, stateJson, summary) => {
        const w = widgets.get(nodeId);
        if (!w) return false;
        widgets.set(nodeId, { ...w, state_json: stateJson, summary: summary ?? w.summary });
        return true;
      },
      updateWidgetRuntime: (commit) => {
        commits.push(commit);
        const w = widgets.get(commit.nodeId);
        if (!w) return false;
        widgets.set(commit.nodeId, {
          ...w,
          snapshot_data_url: commit.snapshotDataUrl !== undefined ? commit.snapshotDataUrl : w.snapshot_data_url,
          error_message: commit.errorMessage !== undefined ? commit.errorMessage : w.error_message,
        });
        return true;
      },
      onWidgetsUpdated: (_list, _active, nonce) => {
        latestNonce = nonce;
      },
      onCommitUi: () => undefined,
    });

    assert.equal(ctrl.activateAt(10, 10), false);
    assert.equal(ctrl.activateAt(150, 150), true);
    assert.equal(ctrl.handleSandboxMessage("w1", { type: "ready" }), true);
    assert.equal(
      ctrl.handleSandboxMessage("w1", { type: "widgetState", state: { minutes: 10 }, summary: "10m left" }),
      true,
    );
    assert.equal(widgets.get("w1")?.state_json, '{"minutes":10}');

    ctrl.deactivate();
    assert.equal(activeId, null);
    assert.ok(commits.some((c) => c.nodeId === "w1" && isSafeImageDataUrl(c.snapshotDataUrl ?? "")));
    assert.ok(latestNonce >= 2);
  });

  void it("isolates crashed, malformed, and timed-out widgets without wedging the pooled sandbox", async () => {
    const widgets = new Map<string, VisibleWidget>([
      ["w-bad", makeWidget({ node_id: "w-bad", title: "Broken" })],
      ["w-good", makeWidget({ node_id: "w-good", title: "Healthy" })],
    ]);
    let activeId: string | null = null;
    const observed = { active: null as VisibleWidget | null, nonce: 0 };
    const getObservedActive = (): VisibleWidget | null => observed.active;

    const ctrl = createWidgetController({
      readVisibleWidgets: () => [...widgets.values()],
      readActiveWidgetSession: () => {
        if (!activeId) return null;
        const w = widgets.get(activeId);
        return w ? { ...w, is_interacting: true } : null;
      },
      beginWidgetInteractionAt: (sx) => {
        activeId = sx < 500 ? "w-bad" : "w-good";
        const w = widgets.get(activeId);
        if (!w) return null;
        const next = { ...w, is_interacting: true };
        widgets.set(activeId, next);
        return next;
      },
      endWidgetInteraction: () => {
        if (activeId) {
          const w = widgets.get(activeId);
          if (w) widgets.set(activeId, { ...w, is_interacting: false });
        }
        activeId = null;
      },
      updateWidgetState: () => true,
      updateWidgetRuntime: (commit) => {
        const w = widgets.get(commit.nodeId);
        if (!w) return false;
        widgets.set(commit.nodeId, {
          ...w,
          snapshot_data_url: commit.snapshotDataUrl !== undefined ? commit.snapshotDataUrl : w.snapshot_data_url,
          error_message: commit.errorMessage !== undefined ? commit.errorMessage : w.error_message,
        });
        return true;
      },
      onWidgetsUpdated: (_list, active, n) => {
        observed.active = active;
        observed.nonce = n;
      },
      onCommitUi: () => undefined,
    });

    // 1. Malformed postMessage payload isolates w-bad to fallback and resets sandbox.
    assert.equal(ctrl.activateAt(100, 100), true);
    const nonceBefore = observed.nonce;
    assert.equal(ctrl.handleSandboxMessage("w-bad", { type: "snapshot", dataUrl: "javascript:alert(1)" }), false);
    assert.equal(getObservedActive(), null);
    assert.equal(widgets.get("w-bad")?.error_message, "Malformed widget message payload");
    assert.ok(observed.nonce > nonceBefore);

    // 2. Subsequent healthy widget still activates cleanly in the pooled sandbox.
    assert.equal(ctrl.activateAt(600, 100), true);
    assert.equal(getObservedActive()?.node_id, "w-good");

    // 3. Watchdog timeout isolates hung widget cleanly.
    await new Promise<void>((resolve) => {
      const wd = createWidgetWatchdog(15, () => {
        ctrl.handleTimeout("w-good");
        resolve();
      });
      wd.arm();
      assert.equal(wd.isArmed(), true);
    });
    assert.equal(getObservedActive(), null);
    assert.equal(widgets.get("w-good")?.error_message, "Widget timed out before becoming ready");
  });

  void it("recovers after transient error on re-activate -> ready -> widgetState -> deactivate", () => {
    const widgets = new Map<string, VisibleWidget>([["w1", makeWidget({ node_id: "w1" })]]);
    let activeId: string | null = null;
    const ctrl = createWidgetController({
      readVisibleWidgets: () => [...widgets.values()],
      readActiveWidgetSession: () => {
        const w = activeId ? widgets.get(activeId) : undefined;
        return w ? { ...w, is_interacting: true } : null;
      },
      beginWidgetInteractionAt: () => {
        activeId = "w1";
        const w = widgets.get("w1");
        if (!w) return null;
        const next = { ...w, is_interacting: true };
        widgets.set("w1", next);
        return next;
      },
      endWidgetInteraction: () => {
        const w = activeId ? widgets.get(activeId) : undefined;
        if (w && activeId) widgets.set(activeId, { ...w, is_interacting: false });
        activeId = null;
      },
      updateWidgetState: (nodeId, stateJson, summary) => {
        const w = widgets.get(nodeId);
        if (!w) return false;
        widgets.set(nodeId, { ...w, state_json: stateJson, summary: summary ?? w.summary });
        return true;
      },
      updateWidgetRuntime: (commit) => {
        const w = widgets.get(commit.nodeId);
        if (!w) return false;
        const nextSnap = commit.snapshotDataUrl !== undefined ? commit.snapshotDataUrl : w.snapshot_data_url;
        const rawErr = commit.errorMessage;
        const nextErr = rawErr === undefined ? w.error_message : rawErr?.trim() ? rawErr : null;
        widgets.set(commit.nodeId, { ...w, snapshot_data_url: nextSnap, error_message: nextErr });
        return true;
      },
      onWidgetsUpdated: () => undefined,
      onCommitUi: () => undefined,
    });

    assert.equal(ctrl.activateAt(150, 150), true);
    assert.equal(ctrl.handleSandboxMessage("w1", { type: "error", message: "transient error" }), false);
    assert.equal(widgets.get("w1")?.error_message, "transient error");
    assert.equal(widgets.get("w1")?.snapshot_data_url, null);

    assert.equal(ctrl.activateAt(150, 150), true);
    assert.equal(ctrl.handleSandboxMessage("w1", { type: "ready" }), true);
    assert.equal(widgets.get("w1")?.error_message, null);
    assert.equal(ctrl.handleSandboxMessage("w1", { type: "widgetState", state: { step: 2 }, summary: "step=2" }), true);

    ctrl.deactivate();
    assert.equal(activeId, null);
    assert.equal(widgets.get("w1")?.error_message, null);
    assert.equal(widgets.get("w1")?.summary, "step=2");
    assert.equal(isSafeImageDataUrl(widgets.get("w1")?.snapshot_data_url ?? ""), true);
  });

  void it("skips dead-node runtime commits when the active widget is deleted remotely", () => {
    const widgets = new Map<string, VisibleWidget>([["w-del", makeWidget({ node_id: "w-del" })]]);
    let activeId: string | null = "w-del";
    const runtimeCalls: string[] = [];
    const observed = { active: null as VisibleWidget | null, nonce: 0 };
    const getObservedActive = (): VisibleWidget | null => observed.active;

    const ctrl = createWidgetController({
      readVisibleWidgets: () => [...widgets.values()],
      readActiveWidgetSession: () => {
        const w = activeId ? widgets.get(activeId) : undefined;
        return w ? { ...w, is_interacting: true } : null;
      },
      beginWidgetInteractionAt: () => null,
      endWidgetInteraction: () => {
        activeId = null;
      },
      updateWidgetState: () => true,
      updateWidgetRuntime: (commit) => {
        runtimeCalls.push(commit.nodeId);
        return false;
      },
      onWidgetsUpdated: (_list, active, nonce) => {
        observed.active = active;
        observed.nonce = nonce;
      },
      onCommitUi: () => undefined,
    });

    ctrl.refresh();
    assert.equal(getObservedActive()?.node_id, "w-del");
    const nonceBefore = observed.nonce;

    // Simulate remote sync deletion of the active widget.
    widgets.delete("w-del");
    activeId = null;
    ctrl.refresh();

    assert.equal(getObservedActive(), null);
    assert.ok(observed.nonce > nonceBefore);
    assert.deepEqual(runtimeCalls, []);
  });
});
