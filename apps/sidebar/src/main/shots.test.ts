import { describe, expect, it } from "vitest";
import { nearPointer } from "./shots";

const screen = { width: 3008, height: 1692, scale: 2 };

describe("the crop around the pointer", () => {
  it("centred on it, in the screenshot's pixels", () => {
    expect(nearPointer({ ...screen, x: 1500, y: 800 })).toEqual([900, 1900, 1400, 2200]);
  });

  it("kept inside the screen at its edges", () => {
    expect(nearPointer({ ...screen, x: 10, y: 10 })).toEqual([0, 0, 1400, 2200]);
    expect(nearPointer({ ...screen, x: 3000, y: 1690 })).toEqual([1984, 3816, 1400, 2200]);
  });
});
