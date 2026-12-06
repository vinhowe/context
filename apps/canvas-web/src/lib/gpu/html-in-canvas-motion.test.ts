import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ImageAssetDescriptor } from "../wasm/types.ts";
import type { VisibleWidget } from "../wasm/widget-types.ts";
import { LiveWidgetBudget } from "../widget-live-budget.ts";
import { type DrawableCanvasLike, HtmlInCanvasPool } from "./html-in-canvas.ts";
import {
  attachLiveDrawableActivityListeners,
  type LiveDrawableHost,
  syncLiveDrawableGeometry,
} from "./html-in-canvas-live.ts";
import { IMAGE_STATE_TEXTURE } from "./image-shader.ts";
import type { LiveDrawableSchedulerClock } from "./live-drawable-scheduler.ts";
import { FULL_UV_RECT, type LiveDrawableSlice } from "./live-drawable-slice.ts";
import type { GpuDeviceLike, GpuPipelineLike } from "./webgpu-types.ts";

function makeVirtualClock() {
  let now = 0;
  let nextTimerId = 1;
  let nextRafId = 1;
  const timers = new Map<number, { at: number; cb: () => void }>();
  const rafs = new Map<number, () => void>();

  const clock: LiveDrawableSchedulerClock = {
    requestFrame(cb) {
      const id = nextRafId++;
      rafs.set(id, cb);
      return id;
    },
    cancelFrame(id) {
      rafs.delete(id);
    },
    setTimer(cb, ms) {
      const id = nextTimerId++;
      timers.set(id, { at: now + ms, cb });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer(id) {
      timers.delete(id as unknown as number);
    },
    now() {
      return now;
    },
  };

  function advanceMs(deltaMs: number): void {
    const target = now + deltaMs;
    for (let step = 0; step < 1000; step += 1) {
      let soonestId: number | null = null;
      let soonestAt = target + 1;
      for (const [id, t] of timers) {
        if (t.at <= target && t.at < soonestAt) {
          soonestAt = t.at;
          soonestId = id;
        }
      }
      if (soonestId === null) break;
      const entry = timers.get(soonestId);
      timers.delete(soonestId);
      if (!entry) continue;
      now = entry.at;
      entry.cb();
    }
    now = target;
  }

  function flushFrames(): number {
    const pending = [...rafs.entries()];
    rafs.clear();
    for (const [, cb] of pending) cb();
    return pending.length;
  }

  return { clock, advanceMs, flushFrames, pendingTimers: () => timers.size, pendingFrames: () => rafs.size };
}

function makeFakeElement(id: string): HTMLElement {
  return { id, style: { contentVisibility: "" } } as unknown as HTMLElement;
}

function makeCanvasHarness() {
  const listeners = new Map<string, ((ev: Event) => void)[]>();
  let paintRequests = 0;
  const canvas = {
    content: "fallback",
    setAttribute: () => undefined,
    addEventListener(type: string, fn: (ev: Event) => void) {
      listeners.set(type, [...(listeners.get(type) ?? []), fn]);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      listeners.set(
        type,
        (listeners.get(type) ?? []).filter((f) => f !== fn),
      );
    },
    requestPaint() {
      paintRequests += 1;
    },
    captureElementImage: () => ({ width: 320, height: 240, close: () => undefined }),
    clearElementGeometry: () => undefined,
  } as unknown as DrawableCanvasLike;
  const dispatchPaint = (changedElements?: Element[]) => {
    for (const fn of listeners.get("paint") ?? []) {
      fn({ changedElements } as unknown as Event);
    }
  };
  return { canvas, dispatchPaint, getPaintRequests: () => paintRequests };
}

function makeFakeGpu() {
  let drawCalls = 0;
  const device = {
    createTexture: () => ({ createView: () => ({}), destroy: () => undefined }),
    createBindGroup: () => ({}),
    queue: {
      drawElementImageToTexture: () => {
        drawCalls += 1;
      },
    },
  } as unknown as GpuDeviceLike;
  const pipeline = { getBindGroupLayout: () => ({}) } as unknown as GpuPipelineLike;
  return { device, pipeline, getDrawCalls: () => drawCalls };
}

function makeWidgetDesc(nodeId: string): ImageAssetDescriptor {
  return {
    texture_id: 1,
    kind: "widget_html",
    node_id: nodeId,
    world_width: 320,
    world_height: 240,
    target_px_w: 320,
    target_px_h: 240,
  };
}

function makePool(
  h: ReturnType<typeof makeCanvasHarness>,
  gpu: ReturnType<typeof makeFakeGpu>,
  clk: ReturnType<typeof makeVirtualClock>,
  schedulerOpts: Record<string, unknown> = {},
): HtmlInCanvasPool {
  return new HtmlInCanvasPool({
    canvas: h.canvas,
    device: gpu.device,
    pipeline: gpu.pipeline,
    sampler: {},
    maxDim: 4096,
    scheduler: { clock: clk.clock, ...schedulerOpts },
  });
}

void describe("HTML-in-Canvas native content-visibility scheduler", () => {
  void it("coalesces repaints, yields with content-visibility: hidden, and holds 1 rAF on wake", () => {
    const h = makeCanvasHarness();
    const gpu = makeFakeGpu();
    const clk = makeVirtualClock();
    const pool = makePool(h, gpu, clk, { bootGraceMs: 600 });
    let dirtyCount = 0;
    pool.setOnDirty(() => {
      dirtyCount += 1;
    });

    const elA = makeFakeElement("a");
    const elB = makeFakeElement("b");
    pool.registerLiveElement("w-a", elA);
    pool.registerLiveElement("w-b", elB);
    pool.setElementTier("w-a", "active");
    pool.setElementTier("w-b", "active");
    assert.equal(h.getPaintRequests(), 1);
    assert.equal(pool.resolve(makeWidgetDesc("w-a"))?.state, IMAGE_STATE_TEXTURE);
    assert.equal(pool.resolve(makeWidgetDesc("w-b"))?.state, IMAGE_STATE_TEXTURE);
    assert.equal(gpu.getDrawCalls(), 2);

    // Coalesced active repaints never double-upload before paint.
    h.dispatchPaint([elA, elB]);
    const drawsBefore = gpu.getDrawCalls();
    const dirtyBefore = dirtyCount;
    pool.notifyLiveRepaint("w-a");
    pool.notifyLiveRepaint("w-b");
    assert.equal(h.getPaintRequests(), 2);
    assert.equal(dirtyCount, dirtyBefore);
    assert.equal(pool.resolve(makeWidgetDesc("w-a"))?.state, IMAGE_STATE_TEXTURE);
    assert.equal(gpu.getDrawCalls(), drawsBefore);
    h.dispatchPaint([elA, elB]);
    assert.equal(gpu.getDrawCalls(), drawsBefore + 2);
    assert.equal(dirtyCount, dirtyBefore + 1);

    // Global yield hides both elements natively and ignores paint events fired by hiding.
    const drawsYielded = gpu.getDrawCalls();
    pool.setYielded(true);
    assert.equal(elA.style.contentVisibility, "hidden");
    assert.equal(elB.style.contentVisibility, "hidden");
    h.dispatchPaint([elA, elB]);
    pool.notifyLiveRepaint("w-a");
    assert.equal(gpu.getDrawCalls(), drawsYielded);
    assert.equal(pool.resolve(makeWidgetDesc("w-a"))?.state, IMAGE_STATE_TEXTURE);
    assert.equal(gpu.getDrawCalls(), drawsYielded);

    // Brief false -> true flap inside unyieldDebounceMs keeps drawables suspended without waking.
    pool.setYielded(false);
    clk.advanceMs(40);
    assert.equal(elA.style.contentVisibility, "hidden");
    pool.setYielded(true);
    clk.advanceMs(100);
    assert.equal(elA.style.contentVisibility, "hidden");

    // Genuine unyield past debounce restores visibility, holds latched texture across first 2 wake rAFs
    // (zero-flash for WebGL2/WebGPU), then uploads cleanly after the 2nd wake rAF + paint.
    pool.setYielded(false);
    clk.advanceMs(80);
    assert.equal(elA.style.contentVisibility, "");
    assert.equal(elB.style.contentVisibility, "");
    h.dispatchPaint([elA, elB]);
    assert.equal(gpu.getDrawCalls(), drawsYielded);

    assert.equal(clk.flushFrames(), 2);
    h.dispatchPaint([elA, elB]);
    assert.equal(gpu.getDrawCalls(), drawsYielded);

    assert.equal(clk.flushFrames(), 2);
    h.dispatchPaint([elA, elB]);
    assert.equal(gpu.getDrawCalls(), drawsYielded + 2);
    pool.dispose();
  });

  void it("paces background widgets round-robin via content-visibility while active widgets run continuously", () => {
    const h = makeCanvasHarness();
    const gpu = makeFakeGpu();
    const clk = makeVirtualClock();
    const pool = makePool(h, gpu, clk, { bootGraceMs: 200, backgroundIntervalMs: 200, minStaggerMs: 50 });

    const elA = makeFakeElement("a");
    const elB = makeFakeElement("b");
    const elC = makeFakeElement("c");
    pool.registerLiveElement("w-a", elA);
    pool.registerLiveElement("w-b", elB);
    pool.registerLiveElement("w-c", elC);
    pool.setElementTier("w-c", "active");

    // Initial animated paints (>=3 within 1s) classify all 3 as animated; all stay visible during boot grace.
    h.dispatchPaint([elA, elB, elC]);
    clk.advanceMs(32);
    h.dispatchPaint([elA, elB, elC]);
    clk.advanceMs(32);
    h.dispatchPaint([elA, elB, elC]);
    assert.equal(elA.style.contentVisibility, "");
    assert.equal(elB.style.contentVisibility, "");
    assert.equal(elC.style.contentVisibility, "");

    // After boot grace: animated background widgets suspend; active widget stays continuously visible.
    clk.advanceMs(136);
    assert.equal(elA.style.contentVisibility, "hidden");
    assert.equal(elB.style.contentVisibility, "hidden");
    assert.equal(elC.style.contentVisibility, "");

    // Staggered round-robin wakes only w-a first (200ms / 2 = 100ms slot).
    clk.advanceMs(100);
    assert.equal(elA.style.contentVisibility, "");
    assert.equal(elB.style.contentVisibility, "hidden");
    const drawsBeforePulse = gpu.getDrawCalls();
    clk.flushFrames();
    clk.flushFrames();
    h.dispatchPaint([elA]);
    assert.equal(gpu.getDrawCalls(), drawsBeforePulse + 1);
    assert.equal(elA.style.contentVisibility, "hidden");

    // Next slot wakes w-b while w-a stays hidden.
    clk.advanceMs(100);
    assert.equal(elA.style.contentVisibility, "hidden");
    assert.equal(elB.style.contentVisibility, "");
    clk.flushFrames();
    clk.flushFrames();
    h.dispatchPaint([elB]);
    assert.equal(elB.style.contentVisibility, "hidden");

    // Promoting w-a to active wakes it immediately and keeps it visible after upload.
    pool.setElementTier("w-a", "active");
    assert.equal(elA.style.contentVisibility, "");
    clk.flushFrames();
    clk.flushFrames();
    h.dispatchPaint([elA]);
    assert.equal(elA.style.contentVisibility, "");

    // Urgent slice change wakes sleeping background w-b immediately for 1 crisp rasterization pulse.
    pool.setLiveElementSlice("w-b", { u0: 0, v0: 0, u1: 0.5, v1: 0.5 });
    assert.equal(elB.style.contentVisibility, "");
    clk.flushFrames();
    clk.flushFrames();
    h.dispatchPaint([elB]);
    assert.equal(elB.style.contentVisibility, "hidden");

    pool.dispose();
    assert.equal(clk.pendingTimers(), 0);
    assert.equal(clk.pendingFrames(), 0);
  });

  void it("skips updateElementGeometry when yielded and slice rasterization is unchanged", () => {
    const origMatrix = globalThis.DOMMatrix;
    class FakeMatrix {
      translate() {
        return this;
      }
      translateSelf() {
        return this;
      }
      rotateSelf() {
        return this;
      }
      scaleSelf() {
        return this;
      }
    }
    globalThis.DOMMatrix = FakeMatrix as unknown as typeof DOMMatrix;
    try {
      let geoCalls = 0;
      const canvas = {
        ownerDocument: null,
        updateElementGeometry: () => {
          geoCalls += 1;
        },
      } as unknown as HTMLCanvasElement;
      const makeStyle = () => ({
        width: "",
        height: "",
        zoom: "",
        left: "",
        top: "",
        transform: "",
        pointerEvents: "",
      });
      const host = { hostEl: { style: makeStyle() }, iframe: { style: makeStyle() } } as unknown as LiveDrawableHost;
      const slice: LiveDrawableSlice = {
        worldW: 640,
        worldH: 480,
        cropX: 0,
        cropY: 0,
        hostCssW: 640,
        hostCssH: 480,
        rasterScale: 1,
        uvRect: FULL_UV_RECT,
        isFull: true,
      };
      const pose = { screen_x: 100, screen_y: 80, screen_width: 640, screen_height: 480, zoom: 1, rotation_rad: 0 };

      assert.equal(syncLiveDrawableGeometry(canvas, host, pose, { interactive: true, slice }), true);
      assert.equal(host.hostEl.style.pointerEvents, "auto");
      assert.equal(geoCalls, 1);

      const moved = { ...pose, screen_x: 140, screen_y: 110 };
      assert.equal(
        syncLiveDrawableGeometry(canvas, host, moved, { interactive: true, slice, skipGeometrySync: true }),
        false,
      );
      assert.equal(host.hostEl.style.pointerEvents, "none");
      assert.equal(geoCalls, 1);

      assert.equal(
        syncLiveDrawableGeometry(canvas, host, moved, { interactive: true, slice, skipGeometrySync: false }),
        false,
      );
      assert.equal(host.hostEl.style.pointerEvents, "auto");
      assert.equal(geoCalls, 2);
    } finally {
      globalThis.DOMMatrix = origMatrix;
    }
  });

  void it("wakes sleeping drawable hosts on pointerenter/pointerdown and stops propagation while hidden", () => {
    const handlers = new Map<string, ((ev: Event) => void)[]>();
    const hostEl = {
      style: { contentVisibility: "hidden" },
      addEventListener(type: string, fn: (ev: Event) => void) {
        handlers.set(type, [...(handlers.get(type) ?? []), fn]);
      },
    } as unknown as HTMLElement;
    const states: boolean[] = [];
    const stop = attachLiveDrawableActivityListeners(hostEl, (active) => states.push(active));

    let stopped = false;
    const downEv = {
      stopPropagation() {
        stopped = true;
      },
    } as unknown as Event;
    for (const fn of handlers.get("pointerdown") ?? []) fn(downEv);
    assert.equal(stopped, true);
    assert.deepEqual(states, [true]);

    stop();
    assert.deepEqual(states, [true, false]);
  });

  void it("defers mounting new live widgets while deferNewMounts is true and admits them when idle", () => {
    const budget = new LiveWidgetBudget(4);
    const makeWidget = (id: string): VisibleWidget => ({
      node_id: id,
      bundle_id: "demo",
      title: id,
      html: "<div>hi</div>",
      state_json: "{}",
      summary: null,
      snapshot_data_url: null,
      error_message: null,
      screen_x: 0,
      screen_y: 0,
      screen_width: 640,
      screen_height: 480,
      zoom: 1,
      rotation_rad: 0,
      is_selected: false,
      is_interacting: false,
    });
    const w1 = makeWidget("w-1");
    const w2 = makeWidget("w-2");

    const r1 = budget.reconcile([w1], null, { readOnly: false, erroredIds: new Set() });
    assert.deepEqual([...r1.liveIds], ["w-1"]);
    assert.equal(r1.deferredNewcomers, false);

    // Mid-pan: existing live widget stays mounted, newcomer is deferred until idle.
    const r2 = budget.reconcile([w1, w2], null, { readOnly: false, erroredIds: new Set(), deferNewMounts: true });
    assert.deepEqual([...r2.liveIds], ["w-1"]);
    assert.equal(r2.deferredNewcomers, true);

    // Once idle: deferred newcomer mounts cleanly.
    const r3 = budget.reconcile([w1, w2], null, { readOnly: false, erroredIds: new Set(), deferNewMounts: false });
    assert.deepEqual([...r3.liveIds], ["w-1", "w-2"]);
    assert.equal(r3.deferredNewcomers, false);
  });

  void it("leaves static widgets untouched with zero background timers, and auto-promotes/demotes on paint rate", () => {
    const h = makeCanvasHarness();
    const gpu = makeFakeGpu();
    const clk = makeVirtualClock();
    const pool = makePool(h, gpu, clk, { bootGraceMs: 200, backgroundIntervalMs: 200, minStaggerMs: 50 });

    const elStatic = makeFakeElement("static");
    pool.registerLiveElement("w-static", elStatic);
    h.dispatchPaint([elStatic]);
    clk.advanceMs(200);

    // Static widget (only 1 paint) stays visible with zero background pacing timers and zero hide churn on yield.
    assert.equal(elStatic.style.contentVisibility, "");
    assert.equal(clk.pendingTimers(), 0);
    pool.setYielded(true);
    assert.equal(elStatic.style.contentVisibility, "");
    pool.setYielded(false);
    clk.advanceMs(100);

    // Once it starts animating (>=3 paints within 1s), it auto-promotes into staggered background pacing.
    h.dispatchPaint([elStatic]);
    clk.advanceMs(50);
    h.dispatchPaint([elStatic]);
    clk.advanceMs(50);
    h.dispatchPaint([elStatic]);
    assert.equal(elStatic.style.contentVisibility, "hidden");
    assert.ok(clk.pendingTimers() > 0);

    // Pausing animation while active demotes back to static when returning to background.
    pool.setElementTier("w-static", "active");
    assert.equal(elStatic.style.contentVisibility, "");
    clk.advanceMs(1100);
    pool.setElementTier("w-static", "background");
    assert.equal(elStatic.style.contentVisibility, "");
    assert.equal(clk.pendingTimers(), 0);

    pool.dispose();
  });

  void it("holds manually paused widgets at 0fps across pan/zoom yield and resumes cleanly on active/background", () => {
    const h = makeCanvasHarness();
    const gpu = makeFakeGpu();
    const clk = makeVirtualClock();
    const pool = makePool(h, gpu, clk, { bootGraceMs: 200, backgroundIntervalMs: 200, minStaggerMs: 50 });

    const el = makeFakeElement("p");
    pool.registerLiveElement("w-p", el);
    h.dispatchPaint([el]);
    clk.advanceMs(32);
    h.dispatchPaint([el]);
    clk.advanceMs(32);
    h.dispatchPaint([el]);
    clk.advanceMs(140);

    // Manually pause: hidden, zero pacing timers, stays paused even after yield -> unyield!
    const drawsBefore = gpu.getDrawCalls();
    pool.setElementTier("w-p", "paused");
    assert.equal(el.style.contentVisibility, "hidden");
    assert.equal(clk.pendingTimers(), 0);
    pool.setYielded(true);
    pool.setYielded(false);
    clk.advanceMs(500);
    assert.equal(el.style.contentVisibility, "hidden");
    assert.equal(gpu.getDrawCalls(), drawsBefore);
    // Latched texture still resolves cleanly for full-brightness compositing while paused.
    assert.equal(pool.resolve(makeWidgetDesc("w-p"))?.state, IMAGE_STATE_TEXTURE);

    // Resuming to active wakes via 2-rAF zero-flash guard and uploads fresh frames.
    pool.setElementTier("w-p", "active");
    assert.equal(el.style.contentVisibility, "");
    clk.flushFrames();
    clk.flushFrames();
    h.dispatchPaint([el]);
    assert.equal(gpu.getDrawCalls(), drawsBefore + 1);
    pool.dispose();
  });

  void it("cancels wake rAFs and pulse timeouts on yield, active promotion, and dispose without leaks", () => {
    const h = makeCanvasHarness();
    const gpu = makeFakeGpu();
    const clk = makeVirtualClock();
    const pool = makePool(h, gpu, clk, {
      bootGraceMs: 100,
      backgroundIntervalMs: 120,
      minStaggerMs: 50,
      pulseTimeoutMs: 200,
      unyieldDebounceMs: 0,
    });
    const el = makeFakeElement("race");
    pool.registerLiveElement("w-r", el);
    for (let i = 0; i < 3; i++) {
      h.dispatchPaint([el]);
      clk.advanceMs(20);
    }
    clk.advanceMs(100);
    assert.equal(el.style.contentVisibility, "hidden");

    // Start pulse -> interrupt mid-wake with yield -> cancels both wake rAF and pulse timer!
    clk.advanceMs(120);
    assert.equal(el.style.contentVisibility, "");
    assert.equal(clk.pendingFrames(), 1);
    pool.setYielded(true);
    assert.equal(el.style.contentVisibility, "hidden");
    assert.equal(clk.pendingFrames(), 0);
    assert.equal(clk.pendingTimers(), 0);

    // Unyield -> pulse starts -> promote to active mid-wake -> pulse timeout cancelled, stays visible!
    pool.setYielded(false);
    clk.advanceMs(120);
    assert.equal(clk.pendingFrames(), 1);
    pool.setElementTier("w-r", "active");
    clk.flushFrames();
    clk.flushFrames();
    clk.advanceMs(500);
    assert.equal(el.style.contentVisibility, "");

    pool.dispose();
    pool.setYielded(true);
    pool.setElementTier("w-r", "paused");
    assert.equal(clk.pendingTimers(), 0);
    assert.equal(clk.pendingFrames(), 0);
  });
});
