import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createCanvasRafLoop } from "./canvas-loop.ts";

interface FakeTarget {
  listeners: Map<string, Set<() => void>>;
  addEventListener: (type: string, fn: () => void) => void;
  removeEventListener: (type: string, fn: () => void) => void;
  emit: (type: string) => void;
}

function makeFakeTarget(): FakeTarget {
  const listeners = new Map<string, Set<() => void>>();
  return {
    listeners,
    addEventListener: (type, fn) => {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type, fn) => {
      listeners.get(type)?.delete(fn);
    },
    emit: (type) => {
      for (const fn of listeners.get(type) ?? []) fn();
    },
  };
}

function installFakeDom() {
  const origWindow = (globalThis as { window?: unknown }).window;
  const origRaf = (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
  const origCancel = (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;

  const winTarget = makeFakeTarget();
  const vvTarget = makeFakeTarget();
  const mediaTarget = makeFakeTarget();
  const pendingRaf = new Map<number, (ts: number) => void>();
  let nextId = 1;

  (globalThis as { window: unknown }).window = {
    addEventListener: winTarget.addEventListener,
    removeEventListener: winTarget.removeEventListener,
    visualViewport: {
      addEventListener: vvTarget.addEventListener,
      removeEventListener: vvTarget.removeEventListener,
    },
    matchMedia: () => ({
      matches: false,
      addEventListener: mediaTarget.addEventListener,
      removeEventListener: mediaTarget.removeEventListener,
    }),
  };
  (globalThis as { requestAnimationFrame: (cb: (ts: number) => void) => number }).requestAnimationFrame = (cb) => {
    const id = nextId++;
    pendingRaf.set(id, cb);
    return id;
  };
  (globalThis as { cancelAnimationFrame: (id: number) => void }).cancelAnimationFrame = (id) => {
    pendingRaf.delete(id);
  };

  return {
    winTarget,
    vvTarget,
    mediaTarget,
    pendingCount: () => pendingRaf.size,
    flushNext: (ts: number) => {
      const first = pendingRaf.entries().next();
      if (first.done) return false;
      const [id, cb] = first.value;
      pendingRaf.delete(id);
      cb(ts);
      return true;
    },
    restore: () => {
      (globalThis as { window?: unknown }).window = origWindow;
      (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = origRaf;
      (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame = origCancel;
    },
  };
}

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
});

void describe("createCanvasRafLoop", () => {
  void it("stops scheduling RAF when canvas, presence, and input springs are idle and wakes on schedule()", () => {
    const dom = installFakeDom();
    cleanup = dom.restore;
    const abort = new AbortController();
    let dirtyCount = 0;
    let stepCalls = 0;
    let keepGoing = false;
    let hasPending = false;
    let flushMoved = false;

    const loop = createCanvasRafLoop({
      signal: abort.signal,
      input: {
        flushFrame: () => flushMoved,
        hasPendingFrame: () => hasPending,
      },
      onDirty: () => {
        dirtyCount += 1;
      },
      onStep: () => {
        stepCalls += 1;
        return keepGoing;
      },
    });

    // schedule() before start() must not arm RAF.
    loop.schedule();
    assert.equal(dom.pendingCount(), 0);

    // start() arms exactly one initial frame; when idle, it stops after that frame.
    loop.start();
    assert.equal(dom.pendingCount(), 1);
    loop.schedule();
    assert.equal(dom.pendingCount(), 1);

    assert.equal(dom.flushNext(1000), true);
    assert.equal(stepCalls, 1);
    assert.equal(dom.pendingCount(), 0);

    // Wakes via schedule(), keeps ticking only while onStep or hasPendingFrame returns true.
    keepGoing = true;
    loop.schedule();
    assert.equal(dom.pendingCount(), 1);
    assert.equal(dom.flushNext(1016), true);
    assert.equal(dom.pendingCount(), 1);

    keepGoing = false;
    hasPending = true;
    flushMoved = true;
    assert.equal(dom.flushNext(1032), true);
    assert.equal(dirtyCount, 1);
    assert.equal(dom.pendingCount(), 1);

    hasPending = false;
    flushMoved = false;
    assert.equal(dom.flushNext(1048), true);
    assert.equal(dom.pendingCount(), 0);

    loop.stop();
  });

  void it("wakes on window resize, visualViewport resize, and prefers-color-scheme change, and cleans up on stop()", () => {
    const dom = installFakeDom();
    cleanup = dom.restore;
    const abort = new AbortController();
    let dirtyCount = 0;

    const loop = createCanvasRafLoop({
      signal: abort.signal,
      input: { flushFrame: () => false, hasPendingFrame: () => false },
      onDirty: () => {
        dirtyCount += 1;
      },
      onStep: () => false,
    });

    loop.start();
    assert.equal(dom.flushNext(100), true);
    assert.equal(dom.pendingCount(), 0);

    dom.winTarget.emit("resize");
    assert.equal(dirtyCount, 1);
    assert.equal(dom.pendingCount(), 1);
    assert.equal(dom.flushNext(116), true);
    assert.equal(dom.pendingCount(), 0);

    dom.vvTarget.emit("resize");
    assert.equal(dirtyCount, 2);
    assert.equal(dom.pendingCount(), 1);
    assert.equal(dom.flushNext(132), true);
    assert.equal(dom.pendingCount(), 0);

    dom.mediaTarget.emit("change");
    assert.equal(dirtyCount, 3);
    assert.equal(dom.pendingCount(), 1);

    // stop() cancels queued RAF, removes listeners, and ignores future schedule() calls.
    loop.stop();
    assert.equal(dom.pendingCount(), 0);
    dom.winTarget.emit("resize");
    dom.vvTarget.emit("resize");
    dom.mediaTarget.emit("change");
    loop.schedule();
    assert.equal(dirtyCount, 3);
    assert.equal(dom.pendingCount(), 0);
  });

  void it("reports exact (scheduledAtMs, idleSleepMs) to onWake whenever schedule() arms an idle loop", () => {
    const dom = installFakeDom();
    cleanup = dom.restore;
    const abort = new AbortController();
    let clock = 1000;
    const wakes: { scheduledAtMs: number; idleSleepMs: number }[] = [];

    const loop = createCanvasRafLoop({
      signal: abort.signal,
      now: () => clock,
      input: { flushFrame: () => false, hasPendingFrame: () => false },
      onDirty: () => undefined,
      onWake: (scheduledAtMs, idleSleepMs) => {
        wakes.push({ scheduledAtMs, idleSleepMs });
      },
      onStep: () => false,
    });

    // Initial start wakes once with infinite idle sleep
    loop.start();
    assert.deepEqual(wakes[0], { scheduledAtMs: 1000, idleSleepMs: Number.POSITIVE_INFINITY });
    // Redundant schedule() while RAF is already armed must NOT call onWake again
    clock = 1004;
    loop.schedule();
    assert.equal(wakes.length, 1);

    clock = 1008;
    assert.equal(dom.flushNext(clock), true);

    // Consecutive 8ms wheel tick reports idleSleepMs = 8ms (continuous)
    clock = 1016;
    loop.schedule();
    assert.deepEqual(wakes[1], { scheduledAtMs: 1016, idleSleepMs: 8 });
    clock = 1017;
    assert.equal(dom.flushNext(clock), true);

    // Slow 110ms frame followed immediately (2ms later) reports idleSleepMs = 2ms
    clock = 1033;
    loop.schedule();
    assert.deepEqual(wakes[2], { scheduledAtMs: 1033, idleSleepMs: 16 });
    clock = 1143;
    assert.equal(dom.flushNext(clock), true);
    clock = 1145;
    loop.schedule();
    assert.deepEqual(wakes[3], { scheduledAtMs: 1145, idleSleepMs: 2 });
    clock = 1153;
    assert.equal(dom.flushNext(clock), true);

    // 45ms trackpad deceleration pause & 150ms idle pause both report exact idleSleepMs
    clock = 1198;
    loop.schedule();
    assert.deepEqual(wakes[4], { scheduledAtMs: 1198, idleSleepMs: 45 });
    clock = 1200;
    assert.equal(dom.flushNext(clock), true);

    clock = 1350;
    loop.schedule();
    assert.deepEqual(wakes[5], { scheduledAtMs: 1350, idleSleepMs: 150 });

    loop.stop();
  });

  void it("ignores re-entrant schedule() called inside tick() via flushFrame/onDirty without arming extra RAF or firing onWake", () => {
    const dom = installFakeDom();
    cleanup = dom.restore;
    const abort = new AbortController();
    let clock = 1000;
    let wakes = 0;
    const loop = createCanvasRafLoop({
      signal: abort.signal,
      now: () => clock,
      input: {
        flushFrame: () => {
          loop.schedule(); // simulates onPan -> markDirty -> loop.schedule()
          return true;
        },
        hasPendingFrame: () => false,
      },
      onDirty: () => {
        loop.schedule();
      },
      onWake: () => {
        wakes += 1;
      },
      onStep: () => false,
    });

    loop.start();
    assert.equal(wakes, 1);
    clock = 1016;
    assert.equal(dom.flushNext(clock), true);
    // Must NOT have fired a second onWake or armed an extra idle RAF during tick()
    assert.equal(wakes, 1);
    assert.equal(dom.pendingCount(), 0);
    loop.stop();
  });

  void it("captures frameStartMs before input.flushFrame so profiler accounts for pre-render input work", () => {
    const dom = installFakeDom();
    cleanup = dom.restore;
    const abort = new AbortController();
    let clock = 500;
    const seenStarts: (number | undefined)[] = [];
    const loop = createCanvasRafLoop({
      signal: abort.signal,
      now: () => clock,
      input: {
        flushFrame: () => {
          clock += 14; // simulate expensive pre-render flush work
          return true;
        },
        hasPendingFrame: () => false,
      },
      onDirty: () => undefined,
      onStep: (_dt, _dark, frameStartMs) => {
        seenStarts.push(frameStartMs);
        return false;
      },
    });

    loop.start();
    clock = 516;
    assert.equal(dom.flushNext(clock), true);
    assert.deepEqual(seenStarts, [516]);
    assert.equal(clock, 530);
    loop.stop();
  });

  void it("renders and flushes frames when visible is true even if keyboard focus is false, and pauses when hidden", () => {
    const dom = installFakeDom();
    cleanup = dom.restore;
    const abort = new AbortController();
    let visible = true;
    let stepCalls = 0;
    let flushCalls = 0;

    const loop = createCanvasRafLoop({
      signal: abort.signal,
      isVisible: () => visible,
      isActive: () => false,
      input: {
        flushFrame: () => {
          flushCalls += 1;
          return false;
        },
        hasPendingFrame: () => false,
      },
      onDirty: () => undefined,
      onStep: () => {
        stepCalls += 1;
        return false;
      },
    });

    // Unfocused but visible split pane must render initial frame and flush scheduled wheel/pan frames.
    loop.start();
    assert.equal(dom.pendingCount(), 1);
    assert.equal(dom.flushNext(100), true);
    assert.equal(stepCalls, 1);
    assert.equal(flushCalls, 1);

    // Wheel/pan on unfocused visible pane schedules and flushes immediately.
    loop.schedule();
    assert.equal(dom.pendingCount(), 1);
    assert.equal(dom.flushNext(116), true);
    assert.equal(stepCalls, 2);
    assert.equal(flushCalls, 2);

    // Genuinely hidden keep-alive tab (visible = false) must not arm RAF.
    visible = false;
    loop.schedule();
    assert.equal(dom.pendingCount(), 0);
    assert.equal(stepCalls, 2);

    // Returning to visible resumes cleanly.
    visible = true;
    loop.schedule();
    assert.equal(dom.pendingCount(), 1);
    assert.equal(dom.flushNext(132), true);
    assert.equal(stepCalls, 3);
    loop.stop();
  });
});
