import { describe, expect, it } from "vitest";
import { nearGap, nearPointer } from "./shots";

const screen = { width: 3008, height: 1692 };

describe("the shots around the pointer", () => {
  it("are of the part of the screen around it, kept on the screen at its edges", () => {
    expect(nearPointer({ ...screen, x: 1500, y: 800 })).toEqual([1000, 480, 1000, 640]);
    expect(nearPointer({ ...screen, x: 10, y: 10 })).toEqual([0, 0, 1000, 640]);
    expect(nearPointer({ ...screen, x: 3000, y: 1690 })).toEqual([2008, 1052, 1000, 640]);
  });

  it("come every quarter second at first, easing off to a minute apart", () => {
    expect([0, 1999, 2000, 6000, 20_000, 60_000, 300_000, 3_600_000].map(nearGap)).toEqual([
      250, 250, 500, 1000, 2500, 10_000, 30_000, 60_000,
    ]);
  });
});
