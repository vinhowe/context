import { describe, expect, it } from "vitest";
import { clampPopoverPosition, computeOverlayBounds, OVERLAY_META } from "../../shared/browser-overlay.js";

describe("browser overlay layout geometry", () => {
  it("returns null for none and full host bounds for modal and anchored-modal overlays", () => {
    expect(computeOverlayBounds({ kind: "none" }, { width: 1200, height: 800 })).toBeNull();
    expect(
      computeOverlayBounds(
        { kind: "basic-auth", requestId: "1", host: "example.com", realm: "API" },
        { width: 1200, height: 800 },
      ),
    ).toEqual({ x: 0, y: 0, width: 1200, height: 800 });
    expect(
      computeOverlayBounds(
        { kind: "downloads", anchor: { x: 900, y: 12, width: 28, height: 28 } },
        { width: 1200, height: 800 },
      ),
    ).toEqual({ x: 0, y: 0, width: 1200, height: 800 });
  });

  it("computes tightly-bounded floating bounds for non-modal permission prompts", () => {
    const rect = computeOverlayBounds(
      {
        kind: "permission",
        anchor: { x: 260, y: 12, width: 24, height: 24 },
        prompt: { requestId: "p1", origin: "https://meet.google.com", permission: "media", detail: "Camera" },
      },
      { width: 1200, height: 800 },
    );
    expect(rect).toEqual({
      x: 260,
      y: 42,
      width: OVERLAY_META.permission.width,
      height: OVERLAY_META.permission.height,
    });
  });

  it("clamps floating and anchored popover coordinates inside viewport edges", () => {
    const clamped = clampPopoverPosition({ x: 1150, y: 12, width: 28, height: 28 }, 360, { width: 1200, height: 800 });
    expect(clamped.left).toBe(818);
    expect(clamped.top).toBe(46);
  });
});
