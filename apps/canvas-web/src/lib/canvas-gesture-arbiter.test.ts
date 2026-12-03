import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CanvasGestureArbiter, type CanvasGestureArbiterTarget } from "./canvas-gesture-arbiter.ts";

function makeFakeWindowTarget() {
  const listeners = new Map<string, Set<EventListener>>();
  const target: CanvasGestureArbiterTarget = {
    addEventListener(type, listener) {
      const set = listeners.get(type) ?? new Set<EventListener>();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
  };
  const dispatch = (type: string, detail: Record<string, unknown> = {}) => {
    const ev = {
      type,
      stopPropagation() {
        ev.stopped = true;
      },
      stopped: false,
      ...detail,
    };
    for (const fn of [...(listeners.get(type) ?? [])]) fn(ev as unknown as Event);
    return ev;
  };
  const totalListeners = () => [...listeners.values()].reduce((acc, s) => acc + s.size, 0);
  return { target, dispatch, totalListeners };
}

function makeFakeRoot() {
  const attrs = new Map<string, string>();
  const el = {
    setAttribute(k: string, v: string) {
      attrs.set(k, v);
    },
    removeAttribute(k: string) {
      attrs.delete(k);
    },
    getAttribute(k: string) {
      return attrs.get(k) ?? null;
    },
  } as unknown as HTMLElement;
  return { el, getGestureAttr: () => attrs.get("data-canvas-gesture") ?? null };
}

void describe("CanvasGestureArbiter", () => {
  void it("synchronously sets data-canvas-gesture on window drag start and completes on window pointerup", () => {
    const win = makeFakeWindowTarget();
    const root = makeFakeRoot();
    const activeLog: boolean[] = [];
    const arbiter = new CanvasGestureArbiter({
      target: win.target,
      onActiveChange: (active) => activeLog.push(active),
    });
    arbiter.attachRoot(root.el);

    const moves: number[] = [];
    let ended = false;
    let cancelled = false;
    arbiter.beginWindowGesture({
      pointerId: 7,
      onMove: (e) => moves.push(e.clientX),
      onEnd: () => {
        ended = true;
      },
      onCancel: () => {
        cancelled = true;
      },
    });

    // Synchronous zero-frame shield immediately active before pointerdown returns.
    assert.equal(arbiter.isActive, true);
    assert.equal(root.getGestureAttr(), "active");
    assert.deepEqual(activeLog, [true]);

    // Unrelated pointer IDs are ignored.
    win.dispatch("pointermove", { pointerId: 99, clientX: 500 });
    assert.deepEqual(moves, []);

    // Matching pointer moves and lifts via persistent window listener (even if initiating pill unmounted).
    const moveEv = win.dispatch("pointermove", { pointerId: 7, clientX: 140 });
    assert.equal(moveEv.stopped, true);
    assert.deepEqual(moves, [140]);

    const upEv = win.dispatch("pointerup", { pointerId: 7, clientX: 160 });
    assert.equal(upEv.stopped, true);
    assert.equal(ended, true);
    assert.equal(cancelled, false);
    assert.equal(arbiter.isActive, false);
    assert.equal(root.getGestureAttr(), null);
    assert.deepEqual(activeLog, [true, false]);
    assert.equal(win.totalListeners(), 0);
  });

  void it("cancels stuck window drags cleanly on blur, pointercancel, or overlapping drag start", () => {
    const win = makeFakeWindowTarget();
    const root = makeFakeRoot();
    const arbiter = new CanvasGestureArbiter({ target: win.target });
    arbiter.attachRoot(root.el);

    let cancelCount = 0;
    arbiter.beginWindowGesture({
      pointerId: 1,
      onCancel: () => {
        cancelCount += 1;
      },
    });
    win.dispatch("blur");
    assert.equal(cancelCount, 1);
    assert.equal(arbiter.isActive, false);
    assert.equal(root.getGestureAttr(), null);

    arbiter.beginWindowGesture({
      pointerId: 2,
      onCancel: () => {
        cancelCount += 1;
      },
    });
    win.dispatch("pointercancel", { pointerId: 2 });
    assert.equal(cancelCount, 2);
    assert.equal(arbiter.isActive, false);

    // Starting a new window gesture cancels any prior unended gesture symmetrically.
    arbiter.beginWindowGesture({
      pointerId: 3,
      onCancel: () => {
        cancelCount += 1;
      },
    });
    arbiter.beginWindowGesture({ pointerId: 4 });
    assert.equal(cancelCount, 3);
    assert.equal(arbiter.isActive, true);
    arbiter.dispose();
    assert.equal(win.totalListeners(), 0);
  });

  void it("tracks multi-touch canvas pointers and recovers if pointerup only reaches window or blur fires", () => {
    const win = makeFakeWindowTarget();
    const root = makeFakeRoot();
    const arbiter = new CanvasGestureArbiter({ target: win.target });
    arbiter.attachRoot(root.el);

    arbiter.beginCanvasPointer(10);
    arbiter.beginCanvasPointer(11);
    assert.equal(arbiter.isActive, true);
    assert.equal(root.getGestureAttr(), "active");

    // First finger lifts -> still shielded while second finger is down.
    arbiter.endCanvasPointer(10);
    assert.equal(arbiter.isActive, true);
    assert.equal(root.getGestureAttr(), "active");

    // Second finger's pointerup only reaches window (e.g. lost capture over an iframe) -> still clears cleanly.
    win.dispatch("pointerup", { pointerId: 11 });
    assert.equal(arbiter.isActive, false);
    assert.equal(root.getGestureAttr(), null);
    assert.equal(win.totalListeners(), 0);
  });
});
