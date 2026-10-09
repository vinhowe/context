import { describe, expect, it } from "vitest";
import { doubleTaps, singleTaps, tapsOf, type Tap } from "./taps";

/** How many times a run of right ⌘ comings and goings fires. */
function fired(...events: [Tap, number][]): number {
  let n = 0;
  const feed = doubleTaps(() => n++);
  for (const [tap, at] of events) feed(tap, at);
  return n;
}

describe("right ⌘ twice", () => {
  it("fires on two quick taps, once", () => {
    expect(fired(["down", 0], ["up", 80], ["down", 200], ["up", 280])).toBe(1);
    expect(fired(["down", 0], ["up", 80], ["down", 200], ["up", 280], ["down", 400], ["up", 480])).toBe(1);
  });

  it("not on one tap, a hold, or taps too far apart", () => {
    expect(fired(["down", 0], ["up", 80])).toBe(0);
    expect(fired(["down", 0], ["up", 80], ["down", 200], ["up", 900])).toBe(0);
    expect(fired(["down", 0], ["up", 80], ["down", 600], ["up", 680])).toBe(0);
  });

  it("not when anything else happens in between (⌘ with a key is a shortcut)", () => {
    expect(fired(["down", 0], ["up", 80], ["other", 120], ["down", 200], ["up", 280])).toBe(0);
    expect(fired(["down", 0], ["other", 40], ["up", 80], ["down", 200], ["up", 280])).toBe(0);
  });
});

/** How many times a run of right ⌥ comings and goings fires. */
function tapped(...events: [Tap, number][]): number {
  let n = 0;
  const feed = singleTaps(() => n++);
  for (const [tap, at] of events) feed(tap, at);
  return n;
}

describe("right ⌥ once", () => {
  it("fires as each quick tap ends", () => {
    expect(tapped(["down", 0], ["up", 80])).toBe(1);
    expect(tapped(["down", 0], ["up", 80], ["down", 200], ["up", 280])).toBe(2);
  });

  it("not on a hold, or with anything else in between (⌥ with a key types a letter)", () => {
    expect(tapped(["down", 0], ["up", 500])).toBe(0);
    expect(tapped(["down", 0], ["other", 40], ["up", 80])).toBe(0);
    expect(tapped(["up", 80])).toBe(0);
  });

  it("right ⌘'s taps are something else to right ⌥, and the other way round", () => {
    expect(tapsOf(0)).toEqual({ cmd: "down", opt: "other" });
    expect(tapsOf(3)).toEqual({ cmd: "other", opt: "down" });
    expect(tapsOf(4)).toEqual({ cmd: "other", opt: "up" });
  });
});
