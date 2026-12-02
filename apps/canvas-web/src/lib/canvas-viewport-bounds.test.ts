import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clampPopoverAboveAnchor, getCanvasContainerBounds, type ViewportBounds } from "./canvas-viewport-bounds.ts";

void describe("canvas-viewport-bounds", () => {
  void it("clamps top-layer popover within embedded [data-canvas-root] bounds rather than full window", () => {
    const embeddedCanvas: ViewportBounds = { left: 260, top: 36, right: 980, bottom: 780, width: 720, height: 744 };

    // Anchor near left edge of embedded pane stays inside embeddedCanvas.left + halfWidth + margin.
    const nearLeft = clampPopoverAboveAnchor({ left: 270, top: 700, width: 40 }, embeddedCanvas, 104, 8);
    assert.equal(nearLeft.left, 260 + 104 + 8);

    // Anchor near right edge of embedded pane stays inside embeddedCanvas.right - halfWidth - margin.
    const nearRight = clampPopoverAboveAnchor({ left: 950, top: 700, width: 40 }, embeddedCanvas, 104, 8);
    assert.equal(nearRight.left, 980 - 104 - 8);

    // Centered anchor keeps exact anchor center.
    const centered = clampPopoverAboveAnchor({ left: 600, top: 700, width: 40 }, embeddedCanvas, 104, 8);
    assert.equal(centered.left, 620);
    assert.equal(centered.bottom, 780 - 700 + 8);
  });

  void it("resolves container bounds from closest [data-canvas-root] element when present", () => {
    const fakeAnchor = {
      closest: (selector: string) =>
        selector === "[data-canvas-root]"
          ? { getBoundingClientRect: () => ({ left: 220, top: 36, right: 1200, bottom: 800, width: 980, height: 764 }) }
          : null,
    } as unknown as Element;

    assert.deepEqual(getCanvasContainerBounds(fakeAnchor), {
      left: 220,
      top: 36,
      right: 1200,
      bottom: 800,
      width: 980,
      height: 764,
    });
  });
});
