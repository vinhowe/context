import { describe, expect, it } from "vitest";
import { turnsOf } from "./pack";

/** A note `h` tall at the band's size, each smaller size 10 shorter. */
const note = (h: number) => [h, h - 10, h - 20, h - 30, h - 40];

describe("the band's turns", () => {
  it("put as many whole notes on a turn as fit, in order", () => {
    expect(turnsOf([note(20), note(20), note(30), note(20)], 84, 5)).toEqual([
      [
        { note: 0, size: 14 },
        { note: 1, size: 14 },
        { note: 2, size: 14 },
      ],
      [{ note: 3, size: 14 }],
    ]);
  });

  it("set a note too long for the band smaller, on a turn of its own", () => {
    expect(turnsOf([note(20), note(100), note(20)], 84, 5)).toEqual([
      [{ note: 0, size: 14 }],
      [{ note: 1, size: 12 }],
      [{ note: 2, size: 14 }],
    ]);
  });
});
