import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createWidgetHoverBridge, isWidgetOverlayTarget } from "./widget-live-budget.ts";

class FakeElement {
  private readonly attrs: Record<string, string>;
  constructor(attrs: Record<string, string> = {}) {
    this.attrs = attrs;
  }
  closest(selector: string): FakeElement | null {
    if (selector.includes("[data-widget-id]") && "data-widget-id" in this.attrs) return this;
    if (selector.includes("[data-widget-drawable]") && "data-widget-drawable" in this.attrs) return this;
    return null;
  }
}

void describe("canvas widget DOM hover bridge", () => {
  void it("forwards client/canvas hover and only clears hover when leaving canvas and widgets", () => {
    const prevElement = globalThis.Element;
    (globalThis as unknown as { Element: unknown }).Element = FakeElement;
    try {
      const hoverCalls: Array<[number, number]> = [];
      let clearCalls = 0;
      let redraws = 0;
      let redrawPending = false;
      const fakeCanvas = {} as EventTarget;

      const bridge = createWidgetHoverBridge({
        getCanvasEl: () => fakeCanvas,
        readOrigin: () => ({ left: 40, top: 20 }),
        canHover: () => true,
        forwardHover: (sx, sy) => {
          hoverCalls.push([sx, sy]);
          return redrawPending;
        },
        clearHover: () => {
          clearCalls += 1;
          return redrawPending;
        },
        onRedrawNeeded: () => {
          redraws += 1;
        },
      });

      assert.equal(isWidgetOverlayTarget(new FakeElement({ "data-widget-id": "w1" }) as unknown as EventTarget), true);
      assert.equal(
        isWidgetOverlayTarget(new FakeElement({ "data-widget-drawable": "w1" }) as unknown as EventTarget),
        true,
      );
      assert.equal(isWidgetOverlayTarget(new FakeElement() as unknown as EventTarget), false);

      redrawPending = true;
      bridge.notifyHoverClient(140, 100);
      assert.deepEqual(hoverCalls, [[100, 80]]);
      assert.equal(redraws, 1);

      redrawPending = false;
      bridge.notifyHoverPoint(120, 90);
      assert.deepEqual(hoverCalls, [
        [100, 80],
        [120, 90],
      ]);
      assert.equal(redraws, 1);

      // Moving back onto <canvas> (e.g. into the 4px hover bridge or pill) or into another widget keeps hover alive.
      redrawPending = true;
      bridge.notifyHoverLeave(fakeCanvas);
      bridge.notifyHoverLeave(new FakeElement({ "data-widget-id": "w2" }) as unknown as EventTarget);
      assert.equal(clearCalls, 0);

      // Leaving to external toolbar chrome or outside the window clears hover and triggers redraw.
      bridge.notifyHoverLeave(new FakeElement() as unknown as EventTarget);
      bridge.notifyHoverLeave(null);
      assert.equal(clearCalls, 2);
      assert.equal(redraws, 3);
    } finally {
      (globalThis as unknown as { Element: unknown }).Element = prevElement;
    }
  });
});
