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
  vi.advanceTimersByTime(800);
}

/** Pressed for `ms`, as the foot pedal sends it: a 30ms tap, then (held) a 460ms pause and a tap
 *  every 45ms. */
function pedal(key: number, ms: number): void {
  const tap = (): void => {
    feed(key, true);
    vi.advanceTimersByTime(5);
    feed(key, false);
  };
  tap();
  if (ms > 500) {
    vi.advanceTimersByTime(460);
    for (let t = 460; t < ms; t += 45) {
      tap();
      vi.advanceTimersByTime(40);
    }
  }
  vi.advanceTimersByTime(800);
}

describe("the pedals", () => {
  it("F13 tapped: a new task, once", () => {
    hold(13, 80);
    expect(acts).toEqual(["new"]);
  });

  it("F13 held, held down or repeating like the pedal: one new task, then its box", () => {
    hold(13, 900);
    pedal(13, 2000);
    expect(acts).toEqual(["new", "name", "new", "name"]);
  });

  it("F13 tapped on the pedal: one new task, no box", () => {
    pedal(13, 30);
    expect(acts).toEqual(["new"]);
  });

  it("F16 tapped: back, once the press has ended; held: the box instead", () => {
    hold(16, 80);
    pedal(16, 30);
    hold(16, 900);
    pedal(16, 2000);
    expect(acts).toEqual(["back", "back", "pick", "pick"]);
  });
});
