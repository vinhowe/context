import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  clampPopoverAboveAnchor,
  computeKeepRectInViewportPan,
  getCanvasContainerBounds,
  shouldFollowEditorCaret,
  type ViewportBounds,
} from "./canvas-viewport-bounds.ts";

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

  void it("shifts canvas camera left/right/up/down to keep overflowing editor caret inside viewport margins", () => {
    const vp: ViewportBounds = { left: 260, top: 36, right: 1260, bottom: 836, width: 1000, height: 800 };
    const margins = { left: 48, right: 48, top: 56, bottom: 80 };

    // Inside safe margins -> zero pan.
    assert.deepEqual(computeKeepRectInViewportPan({ left: 600, right: 602, top: 300, bottom: 320 }, vp, margins), {
      dx: 0,
      dy: 0,
    });

    // Caret overflows past right safe edge (1260 - 48 = 1212) -> negative dx shifts canvas content left.
    assert.deepEqual(computeKeepRectInViewportPan({ left: 1240, right: 1242, top: 300, bottom: 320 }, vp, margins), {
      dx: -30,
      dy: 0,
    });

    // Caret overflows past left safe edge (260 + 48 = 308) -> positive dx shifts canvas content right.
    assert.deepEqual(computeKeepRectInViewportPan({ left: 280, right: 282, top: 300, bottom: 320 }, vp, margins), {
      dx: 28,
      dy: 0,
    });

    // Caret overflows bottom safe edge (836 - 80 = 756) -> negative dy shifts canvas content up.
    assert.deepEqual(computeKeepRectInViewportPan({ left: 600, right: 602, top: 760, bottom: 786 }, vp, margins), {
      dx: 0,
      dy: -30,
    });

    // Caret overflows top safe edge (36 + 56 = 92) -> positive dy shifts canvas content down.
    assert.deepEqual(computeKeepRectInViewportPan({ left: 600, right: 602, top: 70, bottom: 90 }, vp, margins), {
      dx: 0,
      dy: 22,
    });

    // Sub-0.5px deadband avoids sub-pixel ping-pong.
    assert.deepEqual(computeKeepRectInViewportPan({ left: 1210, right: 1212.3, top: 300, bottom: 320 }, vp, margins), {
      dx: 0,
      dy: 0,
    });
  });

  void it("clamps margins on narrow panes and handles oversized or invalid rects safely", () => {
    const tiny: ViewportBounds = { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 };
    // Margin clamped to 25% (25px) -> safe zone is [25, 75].
    assert.deepEqual(computeKeepRectInViewportPan({ left: 85, right: 87, top: 40, bottom: 55 }, tiny), {
      dx: -12,
      dy: 0,
    });
    // Target wider than safe zone centers cleanly.
    assert.deepEqual(computeKeepRectInViewportPan({ left: 10, right: 110, top: 40, bottom: 55 }, tiny), {
      dx: -10,
      dy: 0,
    });
    // Zero/non-finite viewport -> zero pan.
    assert.deepEqual(
      computeKeepRectInViewportPan(
        { left: Number.NaN, right: 10, top: 10, bottom: 20 },
        { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
      ),
      { dx: 0, dy: 0 },
    );
  });

  void it("follows local edits and keyboard caret navigation while ignoring mouse pointer clicks", () => {
    const tr = (ev?: string) => ({ isUserEvent: (name: string) => ev === name });
    assert.equal(
      shouldFollowEditorCaret({ docChanged: true, selectionSet: true, transactions: [tr("input.type")] }),
      true,
    );
    assert.equal(
      shouldFollowEditorCaret({ docChanged: false, selectionSet: true, transactions: [tr("select")] }),
      true,
    );
    assert.equal(
      shouldFollowEditorCaret({ docChanged: false, selectionSet: true, transactions: [tr("select.pointer")] }),
      false,
    );
    assert.equal(
      shouldFollowEditorCaret({ docChanged: false, selectionSet: false, transactions: [tr("select")] }),
      false,
    );
  });
});
