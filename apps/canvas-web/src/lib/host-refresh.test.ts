import assert from "node:assert/strict";
import { describe, it } from "node:test";
import vm from "node:vm";
import { snapRefreshHz } from "./host-refresh.ts";
import { buildWidgetSrcdoc } from "./widget-srcdoc.ts";

function extractBootstrapScript(srcdoc: string): string {
  const start = srcdoc.indexOf("<script>");
  const end = srcdoc.indexOf("</script>", start);
  assert.ok(start >= 0 && end > start, "Expected bootstrap <script> tag in srcdoc");
  return srcdoc.slice(start + "<script>".length, end);
}

void describe("host refresh snapping and sandboxed widget rAF cap", () => {
  void it("snaps median host frame gaps to canonical display refresh buckets", () => {
    assert.equal(snapRefreshHz(16.67), 60);
    assert.equal(snapRefreshHz(11.11), 90);
    assert.equal(snapRefreshHz(8.33), 120);
    assert.equal(snapRefreshHz(6.94), 144);
    assert.equal(snapRefreshHz(Number.NaN), 60);
    assert.equal(snapRefreshHz(0), 60);
  });

  void it("caps 240Hz OOPIF native rAF to 60fps and upgrades live to 120fps via widgetFrameRate", () => {
    const srcdoc = buildWidgetSrcdoc({
      html: "<div>demo</div>",
      stateJson: "{}",
      widgetId: "w_fluid",
      title: "Fluid",
      maxFps: 60,
    });
    const code = extractBootstrapScript(srcdoc);

    let nextNativeId = 1;
    const nativeQueue = new Map<number, (ts: number) => void>();
    const listeners = new Map<string, Array<(ev: unknown) => void>>();
    const parentWin = { postMessage: () => undefined };
    const win: Record<string, unknown> = {
      parent: parentWin,
      requestAnimationFrame: (cb: (ts: number) => void): number => {
        const id = nextNativeId++;
        nativeQueue.set(id, cb);
        return id;
      },
      cancelAnimationFrame: (id: number): void => {
        nativeQueue.delete(id);
      },
      addEventListener: (type: string, fn: (ev: unknown) => void): void => {
        const arr = listeners.get(type) ?? [];
        arr.push(fn);
        listeners.set(type, arr);
      },
      dispatchEvent: () => true,
    };
    const ctx = vm.createContext({
      window: win,
      document: { readyState: "complete", visibilityState: "visible", querySelector: () => null },
      setTimeout: () => 0,
      clearTimeout: () => undefined,
      CustomEvent: class {},
      Object,
      Math,
      Date,
      isFinite,
      encodeURIComponent,
    });
    vm.runInContext(code, ctx);

    const wrappedRaf = win.requestAnimationFrame as (cb: (ts: number) => void) => number;
    const wrappedCaf = win.cancelAnimationFrame as (id: number) => void;

    // Drain notifyReady's 2 raw rAF ticks before measuring user loop
    const stepNative = (ts: number): void => {
      const batch = [...nativeQueue.entries()];
      nativeQueue.clear();
      for (const [, cb] of batch) cb(ts);
    };
    stepNative(100);
    stepNative(104);

    // Run a widget rAF loop under 240Hz (4.1667ms) native ticks for 1 second (240 ticks)
    const firedAt: number[] = [];
    let loopHandle = 0;
    const widgetLoop = (ts: number): void => {
      firedAt.push(ts);
      loopHandle = wrappedRaf(widgetLoop);
    };
    loopHandle = wrappedRaf(widgetLoop);
    for (let i = 0; i < 240; i++) {
      stepNative(200 + i * (1000 / 240));
    }
    assert.equal(firedAt.length, 60, `Expected 60 widget frames over 1s at 240Hz native ticks, got ${firedAt.length}`);

    // Upgrade live to 120Hz via parent postMessage and run another 1 second at 240Hz native ticks
    for (const fn of listeners.get("message") ?? []) {
      fn({ source: parentWin, data: { type: "widgetFrameRate", maxFps: 120 } });
    }
    const before120 = firedAt.length;
    for (let i = 0; i < 240; i++) {
      stepNative(1200 + i * (1000 / 240));
    }
    assert.equal(firedAt.length - before120, 120, "Expected 120 widget frames after upgrading cap to 120Hz");

    // Verify cancelAnimationFrame empties native queue cleanly
    wrappedCaf(loopHandle);
    assert.equal(nativeQueue.size, 0);
    const h = wrappedRaf(() => {
      throw new Error("cancelled callback must not run");
    });
    assert.equal(nativeQueue.size, 1);
    wrappedCaf(h);
    assert.equal(nativeQueue.size, 0);
  });

  void it("omits the rAF cap wrapper when maxFps is undefined (owner HTML-in-Canvas path)", () => {
    const srcdoc = buildWidgetSrcdoc({
      html: "<div>demo</div>",
      stateJson: "{}",
      widgetId: "w_owner",
      title: "Owner",
    });
    assert.equal(srcdoc.includes("widgetFrameRate"), false);
  });
});
