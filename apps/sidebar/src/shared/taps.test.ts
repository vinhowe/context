import { describe, expect, it } from "vitest";
import { doubleTaps, tapOf, type Tap } from "./taps";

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

describe("what native/taps.m reports", () => {
  it("right ⌥'s taps are something else to right ⌘", () => {
    expect(tapOf(0)).toBe("down");
    expect(tapOf(1)).toBe("up");
    expect(tapOf(3)).toBe("other");
    expect(tapOf(4)).toBe("other");
  });
});
