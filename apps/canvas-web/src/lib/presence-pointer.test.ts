import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { attachViewportPresenceTracker, type ViewportPresenceTarget } from "./presence-pointer.ts";
import type { CanvasSyncHandle } from "./sync.ts";
import { parseWidgetPointerMessage } from "./widget-live-budget.ts";
import { buildWidgetSrcdoc } from "./widget-srcdoc.ts";

interface FakeEventTarget extends ViewportPresenceTarget {
  dispatch(type: string, event?: Record<string, unknown>): void;
  count(): number;
}

function makeFakeTarget(): FakeEventTarget {
  const listeners = new Map<string, Set<EventListener>>();
  return {
    addEventListener(type, listener, options) {
      const set = listeners.get(type) ?? new Set<EventListener>();
      set.add(listener);
      listeners.set(type, set);
      options?.signal?.addEventListener("abort", () => set.delete(listener), { once: true });
    },
    dispatch(type, event = {}) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn({ type, ...event } as unknown as Event);
    },
    count() {
      return [...listeners.values()].reduce((acc, s) => acc + s.size, 0);
    },
  };
}

function makeFakeElement(opts: { insideRoot: boolean; inChrome?: boolean }) {
  return {
    closest(selector: string) {
      if (selector === "[data-canvas-chrome]") return opts.inChrome ? {} : null;
      return null;
    },
    __insideRoot: opts.insideRoot,
  };
}

function makeFakeCanvas(rect: { left: number; top: number; width: number; height: number }) {
  const root = {
    contains(node: unknown) {
      return Boolean((node as { __insideRoot?: boolean } | null)?.__insideRoot);
    },
  };
  return {
    getBoundingClientRect: () => rect,
    closest(selector: string) {
      return selector === "[data-canvas-root]" ? root : null;
    },
  } as unknown as HTMLCanvasElement;
}

void describe("attachViewportPresenceTracker", () => {
  void it("tracks presence across canvas and LiveFrameOverlay embeds while hiding over chrome and external panes", () => {
    const win = makeFakeTarget();
    const docEl = makeFakeTarget();
    const calls: Array<{ x: number; y: number; visible: boolean; force?: boolean | undefined }> = [];
    const sync: CanvasSyncHandle = {
      start() {},
      flushOutbox() {},
      sendPresence(x, y, visible, force) {
        calls.push({ x, y, visible, force });
      },
      dispose() {},
    };
    const canvas = makeFakeCanvas({ left: 100, top: 40, width: 800, height: 600 });
    let active = true;
    const tracker = attachViewportPresenceTracker(canvas, {
      getSync: () => sync,
      isActive: () => active,
      win,
      docEl,
    });

    const liveFrameSurface = makeFakeElement({ insideRoot: true });
    const toolbarButton = makeFakeElement({ insideRoot: true, inChrome: true });
    const sidebarPane = makeFakeElement({ insideRoot: false });

    // Hovering a LiveFrameOverlay div inside [data-canvas-root] emits canvas-relative coords.
    win.dispatch("pointermove", { clientX: 250, clientY: 160, target: liveFrameSurface });
    assert.deepEqual(calls.at(-1), { x: 150, y: 120, visible: true, force: false });

    // Pointer down over embed forces immediate emission.
    win.dispatch("pointerdown", { clientX: 260, clientY: 170, target: liveFrameSurface });
    assert.deepEqual(calls.at(-1), { x: 160, y: 130, visible: true, force: true });

    // Moving onto floating chrome clears cursor presence once (idempotent).
    win.dispatch("pointermove", { clientX: 120, clientY: 60, target: toolbarButton });
    win.dispatch("pointermove", { clientX: 125, clientY: 62, target: toolbarButton });
    assert.equal(calls.length, 3);
    assert.deepEqual(calls.at(-1), { x: 0, y: 0, visible: false, force: false });

    // Embedded sandboxed iframe fallback projects directly into presence.
    tracker.reportEmbeddedPoint(400, 300);
    assert.deepEqual(calls.at(-1), { x: 400, y: 300, visible: true, force: false });

    // Moving into an adjacent pane outside [data-canvas-root] clears presence.
    win.dispatch("pointermove", { clientX: 20, clientY: 200, target: sidebarPane });
    assert.deepEqual(calls.at(-1), { x: 0, y: 0, visible: false, force: false });

    // Leaving document or blurring window clears active presence.
    tracker.reportEmbeddedPoint(300, 200);
    docEl.dispatch("pointerleave");
    assert.deepEqual(calls.at(-1), { x: 0, y: 0, visible: false, force: false });

    tracker.reportEmbeddedPoint(300, 200);
    win.dispatch("blur");
    assert.deepEqual(calls.at(-1), { x: 0, y: 0, visible: false, force: false });

    // Inactive tab suppresses embedded updates.
    active = false;
    const beforeInactive = calls.length;
    tracker.reportEmbeddedPoint(320, 220);
    assert.equal(calls.length, beforeInactive);

    tracker.dispose();
    assert.equal(win.count(), 0);
    assert.equal(docEl.count(), 0);
  });

  void it("parses forwarded widgetPointer messages and injects pointer forwarding into widget srcdoc", () => {
    assert.deepEqual(parseWidgetPointerMessage({ type: "widgetPointer", x: 42.5, y: 88 }), { x: 42.5, y: 88 });
    assert.equal(parseWidgetPointerMessage({ type: "widgetPointer", x: Number.NaN, y: 10 }), null);
    assert.equal(parseWidgetPointerMessage({ type: "widgetWheel", x: 10, y: 10 }), null);

    const html = buildWidgetSrcdoc({ html: "<div>hi</div>", stateJson: "{}", widgetId: "w-1" });
    assert.equal(html.includes('type:"widgetPointer"'), true);
  });
});
