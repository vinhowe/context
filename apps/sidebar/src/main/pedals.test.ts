import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PedalAct } from "$shared/ipc";
import { pedalPresses } from "./pedals";

let acts: PedalAct[] = [];
let feed: (key: number, down: boolean) => void;
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  acts = [];
  feed = pedalPresses((a) => acts.push(a));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A key held for `ms`, as a pedal that holds it sends it. */
function hold(key: number, ms: number): void {
  feed(key, true);
  vi.advanceTimersByTime(ms);
  feed(key, false);
  vi.advanceTimersByTime(500);
}

/** Held for `ms`, as a pedal that repeats the key sends it (down and up every 30ms). */
function repeat(key: number, ms: number): void {
  for (let t = 0; t < ms; t += 30) {
    feed(key, true);
    vi.advanceTimersByTime(10);
    feed(key, false);
    vi.advanceTimersByTime(20);
  }
  vi.advanceTimersByTime(500);
}

describe("the pedals", () => {
  it("F13 tapped: a new task, once", () => {
    hold(13, 80);
    expect(acts).toEqual(["new"]);
  });

  it("F13 held, held down or repeating: one new task, then its box", () => {
    hold(13, 900);
    repeat(13, 900);
    expect(acts).toEqual(["new", "name", "new", "name"]);
  });

  it("F16 tapped: back, on letting go; held: the box instead", () => {
    hold(16, 80);
    repeat(16, 90);
    hold(16, 900);
    repeat(16, 900);
    expect(acts).toEqual(["back", "back", "pick", "pick"]);
  });
});
