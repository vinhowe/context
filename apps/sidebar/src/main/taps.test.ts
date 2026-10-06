import { describe, expect, it } from "vitest";
import { taps, type Tap } from "./taps";

/** How many times a run of right ⌥ comings and goings fires. */
function fired(...events: [Tap, number][]): number {
  let n = 0;
  const feed = taps(() => n++);
  for (const [tap, at] of events) feed(tap, at);
  return n;
}

describe("right ⌥, tapped", () => {
  it("fires on each quick tap", () => {
    expect(fired(["down", 0], ["up", 80])).toBe(1);
    expect(fired(["down", 0], ["up", 80], ["down", 200], ["up", 280])).toBe(2);
  });

  it("not on a hold", () => {
    expect(fired(["down", 0], ["up", 900])).toBe(0);
  });

  it("not when anything else happens while it's down (a key, a click, shift for Wispr Flow)", () => {
    expect(fired(["down", 0], ["other", 40], ["up", 80])).toBe(0);
    expect(fired(["other", 0], ["up", 80])).toBe(0);
  });
});
