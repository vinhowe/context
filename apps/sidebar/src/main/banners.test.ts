import { describe, expect, it } from "vitest";
import { clearOfBanners } from "./banners";

const strip = { x: 2708, y: 30, width: 300, height: 1662 };

describe("keeping clear of notification banners", () => {
  it("moves the top below a banner over the strip, the bottom where it was", () => {
    expect(clearOfBanners(strip, [{ x: 2648, y: 46, width: 344, height: 73 }])).toEqual({
      x: 2708,
      y: 127,
      width: 300,
      height: 1565,
    });
  });

  it("below the lowest of several", () => {
    const placed = clearOfBanners(strip, [
      { x: 2648, y: 46, width: 344, height: 73 },
      { x: 2648, y: 127, width: 344, height: 57 },
    ]);
    expect(placed.y).toBe(192);
  });

  it("stays put with none, or with one elsewhere (another display, the other side)", () => {
    expect(clearOfBanners(strip, [])).toBe(strip);
    expect(clearOfBanners(strip, [{ x: 0, y: 46, width: 344, height: 73 }])).toBe(strip);
  });
});
