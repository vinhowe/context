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
    assert.deepEqual(parseActiveWidgetSession(valid), { ...valid, is_paused: false });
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

function makeWidgetHarness(
  initial: VisibleWidget[],
  beginAt: (sx: number, sy: number, widgets: Map<string, VisibleWidget>) => string | null,
) {
  const widgets = new Map<string, VisibleWidget>(initial.map((w) => [w.node_id, w]));
  let activeId: string | null = null;
  const commits: WidgetRuntimeCommit[] = [];
  const runtimeCalls: string[] = [];
  const observed = { active: null as VisibleWidget | null, nonce: 0 };

  const ctrl = createWidgetController({
    readVisibleWidgets: () => [...widgets.values()],
    readActiveWidgetSession: () => {
      const w = activeId ? widgets.get(activeId) : undefined;
      return w ? { ...w, is_interacting: true } : null;
    },
    beginWidgetInteractionAt: (sx, sy) => {
      const nextId = beginAt(sx, sy, widgets);
      if (!nextId) return null;
      activeId = nextId;
      for (const [id, w] of widgets) {
        widgets.set(id, { ...w, is_interacting: id === nextId });
      }
      return widgets.get(nextId) ?? null;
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
      commits.push(commit);
      runtimeCalls.push(commit.nodeId);
      const w = widgets.get(commit.nodeId);
      if (!w) return false;
      const nextSnap = commit.snapshotDataUrl !== undefined ? commit.snapshotDataUrl : w.snapshot_data_url;
      const rawErr = commit.errorMessage;
      const nextErr = rawErr === undefined ? w.error_message : rawErr?.trim() ? rawErr : null;
      widgets.set(commit.nodeId, { ...w, snapshot_data_url: nextSnap, error_message: nextErr });
      return true;
    },
    onWidgetsUpdated: (view) => {
      observed.active = view.active;
      observed.nonce = view.nonce;
    },
    onCommitUi: () => undefined,
  });

  return {
    ctrl,
    widgets,
    commits,
    runtimeCalls,
    observed,
    getObservedActive: (): VisibleWidget | null => observed.active,
    getActiveId: () => activeId,
    setActiveId: (id: string | null) => {
      activeId = id;
    },
  };
}

void describe("createWidgetController & blast-radius isolation", () => {
  void it("supports activate -> widgetState sync -> deactivate cached snapshot lifecycle", () => {
    const h = makeWidgetHarness([makeWidget({ node_id: "w1" })], (sx) => (sx < 50 ? null : "w1"));

    assert.equal(h.ctrl.activateAt(10, 10), false);
    assert.equal(h.ctrl.activateAt(150, 150), true);
    assert.equal(h.ctrl.handleSandboxMessage("w1", { type: "ready" }), true);
    assert.equal(
      h.ctrl.handleSandboxMessage("w1", { type: "widgetState", state: { minutes: 10 }, summary: "10m left" }),
      true,
    );
    assert.equal(h.widgets.get("w1")?.state_json, '{"minutes":10}');

    h.ctrl.deactivate();
    assert.equal(h.getActiveId(), null);
    assert.ok(h.commits.some((c) => c.nodeId === "w1" && isSafeImageDataUrl(c.snapshotDataUrl ?? "")));
    assert.ok(h.observed.nonce >= 2);
  });

  void it("isolates crashed, malformed, and timed-out widgets without wedging the pooled sandbox", async () => {
    const h = makeWidgetHarness(
      [makeWidget({ node_id: "w-bad", title: "Broken" }), makeWidget({ node_id: "w-good", title: "Healthy" })],
      (sx) => (sx < 500 ? "w-bad" : "w-good"),
    );

    // 1. Malformed postMessage payload isolates w-bad to fallback and resets sandbox.
    assert.equal(h.ctrl.activateAt(100, 100), true);
    const nonceBefore = h.observed.nonce;
    assert.equal(h.ctrl.handleSandboxMessage("w-bad", { type: "snapshot", dataUrl: "javascript:alert(1)" }), false);
    assert.equal(h.getObservedActive(), null);
    assert.equal(h.widgets.get("w-bad")?.error_message, "Malformed widget message payload");
    assert.ok(h.observed.nonce > nonceBefore);

    // 2. Subsequent healthy widget still activates cleanly in the pooled sandbox.
    assert.equal(h.ctrl.activateAt(600, 100), true);
    assert.equal(h.getObservedActive()?.node_id, "w-good");

    // 3. Watchdog timeout isolates hung widget cleanly.
    await new Promise<void>((resolve) => {
      const wd = createWidgetWatchdog(15, () => {
        h.ctrl.handleTimeout("w-good");
        resolve();
      });
      wd.arm();
      assert.equal(wd.isArmed(), true);
    });
    assert.equal(h.getObservedActive(), null);
    assert.equal(h.widgets.get("w-good")?.error_message, "Widget timed out before becoming ready");
  });

  void it("recovers after transient error on re-activate -> ready -> widgetState -> deactivate", () => {
    const h = makeWidgetHarness([makeWidget({ node_id: "w1" })], () => "w1");

    assert.equal(h.ctrl.activateAt(150, 150), true);
    assert.equal(h.ctrl.handleSandboxMessage("w1", { type: "error", message: "transient error" }), false);
    assert.equal(h.widgets.get("w1")?.error_message, "transient error");
    assert.equal(h.widgets.get("w1")?.snapshot_data_url, null);

    assert.equal(h.ctrl.activateAt(150, 150), true);
    assert.equal(h.ctrl.handleSandboxMessage("w1", { type: "ready" }), true);
    assert.equal(h.widgets.get("w1")?.error_message, null);
    assert.equal(
      h.ctrl.handleSandboxMessage("w1", { type: "widgetState", state: { step: 2 }, summary: "step=2" }),
      true,
    );

    h.ctrl.deactivate();
    assert.equal(h.getActiveId(), null);
    assert.equal(h.widgets.get("w1")?.error_message, null);
    assert.equal(h.widgets.get("w1")?.summary, "step=2");
    assert.equal(isSafeImageDataUrl(h.widgets.get("w1")?.snapshot_data_url ?? ""), true);
  });

  void it("skips dead-node runtime commits when the active widget is deleted remotely", () => {
    const h = makeWidgetHarness([makeWidget({ node_id: "w-del" })], () => null);
    h.setActiveId("w-del");

    h.ctrl.refresh();
    assert.equal(h.getObservedActive()?.node_id, "w-del");
    const nonceBefore = h.observed.nonce;

    // Simulate remote sync deletion of the active widget.
    h.widgets.delete("w-del");
    h.setActiveId(null);
    h.ctrl.refresh();

    assert.equal(h.getObservedActive(), null);
    assert.ok(h.observed.nonce > nonceBefore);
    assert.deepEqual(h.runtimeCalls, []);
  });

  void it("commits w1 deactivation snapshot on direct switch activateAt(w1) -> activateAt(w2)", () => {
    const h = makeWidgetHarness(
      [
        makeWidget({ node_id: "w1", title: "First", summary: "first-init" }),
        makeWidget({ node_id: "w2", title: "Second", screen_x: 500 }),
      ],
      (sx) => (sx < 400 ? "w1" : "w2"),
    );

    assert.equal(h.ctrl.activateAt(150, 150), true);
    assert.equal(
      h.ctrl.handleSandboxMessage("w1", { type: "widgetState", state: { step: 7 }, summary: "step-7" }),
      true,
    );
    const nonceBeforeSwitch = h.observed.nonce;

    assert.equal(h.ctrl.activateAt(550, 150), true);
    assert.equal(h.getObservedActive()?.node_id, "w2");
    assert.ok(h.observed.nonce > nonceBeforeSwitch);
    const w1Commit = h.commits.find((c) => c.nodeId === "w1");
    assert.ok(w1Commit !== undefined);
    assert.equal(isSafeImageDataUrl(w1Commit.snapshotDataUrl ?? ""), true);
    assert.equal(isSafeImageDataUrl(h.widgets.get("w1")?.snapshot_data_url ?? ""), true);
    assert.equal(decodeURIComponent(h.widgets.get("w1")?.snapshot_data_url ?? "").includes("step-7"), true);
  });

  void it("skips zoom-out raster capture for unchanged widgets and serializes missing-snapshot captures 1 at a time", async () => {
    let zoom = 1;
    let inFlight = 0;
    let maxInFlight = 0;
    const capturedIds: string[] = [];
    const resolvers: (() => void)[] = [];
    const widgets = [
      makeWidget({ node_id: "w1", snapshot_data_url: null }),
      makeWidget({ node_id: "w2", snapshot_data_url: null }),
    ];
    const ctrl = createWidgetController({
      readVisibleWidgets: () =>
        widgets.map((w) => ({ ...w, zoom, screen_width: 300 * zoom, screen_height: 200 * zoom })),
      readActiveWidgetSession: () => null,
      beginWidgetInteractionAt: () => null,
      endWidgetInteraction: () => undefined,
      updateWidgetState: () => true,
      updateWidgetRuntime: (c) => {
        const target = widgets.find((w) => w.node_id === c.nodeId);
        if (target && c.snapshotDataUrl) target.snapshot_data_url = c.snapshotDataUrl;
        return true;
      },
      captureRasterSnapshot: async (req) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        capturedIds.push(req.nodeId);
        await new Promise<void>((resolve) => resolvers.push(resolve));
        inFlight -= 1;
        return "data:image/png;base64,iVBORw0KGgo=";
      },
      onWidgetsUpdated: () => undefined,
      onCommitUi: () => undefined,
    });

    // Initial refresh sees 2 widgets without snapshots -> must serialize 1 at a time
    ctrl.refresh();
    assert.equal(maxInFlight, 1);
    assert.deepEqual(capturedIds, ["w1"]);
    resolvers.shift()?.();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    assert.equal(maxInFlight, 1);
    assert.deepEqual(capturedIds, ["w1", "w2"]);
    resolvers.shift()?.();
    for (let i = 0; i < 4; i++) await Promise.resolve();

    // Zooming out below 0.38 evicts unchanged widgets WITHOUT re-triggering raster capture
    zoom = 0.25;
    ctrl.refresh();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    assert.deepEqual(capturedIds, ["w1", "w2"]);
  });

  void it("defers offscreen raster captures while camera/pointer is busy and re-queues mid-flight aborts", async () => {
    let busy = true;
    const pendingIdles: (() => void)[] = [];
    let cancelledCount = 0;
    const attempts: string[] = [];
    const committed: string[] = [];
    const widgets = [
      makeWidget({ node_id: "w1", snapshot_data_url: null }),
      makeWidget({ node_id: "w2", snapshot_data_url: null }),
    ];
    let abortFirst = true;
    const ctrl = createWidgetController({
      readVisibleWidgets: () => widgets,
      readActiveWidgetSession: () => null,
      beginWidgetInteractionAt: () => null,
      endWidgetInteraction: () => undefined,
      updateWidgetState: () => true,
      updateWidgetRuntime: (c) => {
        if (c.snapshotDataUrl) committed.push(c.nodeId);
        return true;
      },
      isCaptureBusy: () => busy,
      scheduleCaptureIdle: (cb) => {
        pendingIdles.push(cb);
        return () => {
          cancelledCount += 1;
          const idx = pendingIdles.indexOf(cb);
          if (idx !== -1) pendingIdles.splice(idx, 1);
        };
      },
      captureRasterSnapshot: (req) => {
        attempts.push(req.nodeId);
        if (abortFirst) {
          abortFirst = false;
          busy = true;
          return Promise.resolve(null);
        }
        return Promise.resolve("data:image/png;base64,iVBORw0KGgo=");
      },
      onWidgetsUpdated: () => undefined,
      onCommitUi: () => undefined,
    });

    // Enqueued while busy -> zero captures and zero idle callbacks scheduled.
    ctrl.refresh();
    assert.deepEqual(attempts, []);
    assert.equal(pendingIdles.length, 0);

    // Gesture settles -> schedules idle, then new gesture cancels it before it runs.
    busy = false;
    ctrl.noteIdle();
    assert.equal(pendingIdles.length, 1);
    busy = true;
    ctrl.noteActivity();
    assert.equal(cancelledCount, 1);
    assert.equal(pendingIdles.length, 0);
    assert.deepEqual(attempts, []);

    // Settle again -> first capture aborts mid-flight when busy flips true -> re-queued cleanly.
    busy = false;
    ctrl.noteIdle();
    pendingIdles.shift()?.();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    assert.deepEqual(attempts, ["w1"]);
    assert.deepEqual(committed, []);

    // Next idle drains both w2 and re-queued w1 one at a time.
    busy = false;
    ctrl.noteIdle();
    for (let step = 0; step < 2; step++) {
      pendingIdles.shift()?.();
      for (let i = 0; i < 4; i++) await Promise.resolve();
    }
    assert.deepEqual(committed, ["w2", "w1"]);
  });

  void it("prefers direct live GPU snapshot capture on dirty eviction without queuing offscreen capture", async () => {
    let zoom = 1;
    const offscreenCalls: string[] = [];
    const liveCalls: string[] = [];
    const committed: WidgetRuntimeCommit[] = [];
    const widgets = [makeWidget({ node_id: "w1", snapshot_data_url: "data:image/png;base64,AAAA" })];
    const ctrl = createWidgetController({
      readVisibleWidgets: () =>
        widgets.map((w) => ({ ...w, zoom, screen_width: 300 * zoom, screen_height: 200 * zoom })),
      readActiveWidgetSession: () => null,
      beginWidgetInteractionAt: () => null,
      endWidgetInteraction: () => undefined,
      updateWidgetState: () => true,
      updateWidgetRuntime: (c) => {
        committed.push(c);
        return true;
      },
      captureLiveSnapshot: (nodeId) => {
        liveCalls.push(nodeId);
        return Promise.resolve("data:image/png;base64,iVBORw0KGgo=");
      },
      captureRasterSnapshot: (req) => {
        offscreenCalls.push(req.nodeId);
        return Promise.resolve("data:image/png;base64,BBBB");
      },
      onWidgetsUpdated: () => undefined,
      onCommitUi: () => undefined,
    });

    ctrl.refresh();
    assert.equal(ctrl.handleSandboxMessage("w1", { type: "widgetState", state: { count: 3 } }), true);
    zoom = 0.25;
    ctrl.refresh();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    assert.deepEqual(liveCalls, ["w1"]);
    assert.deepEqual(offscreenCalls, []);
    assert.equal(committed.at(-1)?.snapshotDataUrl, "data:image/png;base64,iVBORw0KGgo=");
  });
});
