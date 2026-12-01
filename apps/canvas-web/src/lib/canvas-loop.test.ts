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

  void it("only fires onWake after genuine idle pauses (>60ms), never between consecutive wheel pan frames", () => {
    const dom = installFakeDom();
    cleanup = dom.restore;
    const abort = new AbortController();
    let clock = 1000;
    let wakes = 0;

    const loop = createCanvasRafLoop({
      signal: abort.signal,
      now: () => clock,
      input: { flushFrame: () => false, hasPendingFrame: () => false },
      onDirty: () => undefined,
      onWake: () => {
        wakes += 1;
      },
      onStep: () => false,
    });

    // Initial start wakes once
    loop.start();
    assert.equal(wakes, 1);
    clock = 1008;
    assert.equal(dom.flushNext(clock), true);

    // Consecutive 120Hz & 60Hz trackpad wheel frames (8ms and 16ms later) must NOT fire onWake
    clock = 1016;
    loop.schedule();
    assert.equal(wakes, 1);
    clock = 1017;
    assert.equal(dom.flushNext(clock), true);

    clock = 1033;
    loop.schedule();
    assert.equal(wakes, 1);
    // Simulate a slow 110ms frame followed immediately (2ms later) by the next wheel tick
    clock = 1143;
    assert.equal(dom.flushNext(clock), true);
    clock = 1145;
    loop.schedule();
    assert.equal(wakes, 1);
    clock = 1153;
    assert.equal(dom.flushNext(clock), true);

    // Genuine 150ms idle pause MUST fire onWake so the idle gap is not counted as a hitch
    clock = 1303;
    loop.schedule();
    assert.equal(wakes, 2);

    loop.stop();
  });
});
