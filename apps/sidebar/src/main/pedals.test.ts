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

/** A press, as the pedal sends it (a 20ms tap), then `after` ms of nothing. */
function press(key: number, after: number): void {
  feed(key, true);
  vi.advanceTimersByTime(20);
  feed(key, false);
  vi.advanceTimersByTime(after);
}

describe("the pedals", () => {
  it("F13 once: a new task, at once", () => {
    feed(13, true);
    expect(acts).toEqual(["new"]);
  });

  it("F13 twice: the one new task, then its box", () => {
    press(13, 200);
    press(13, 1000);
    expect(acts).toEqual(["new", "name"]);
  });

  it("F16 once: back, once it's clear there's no second press; twice: the box instead", () => {
    press(16, 1000);
    press(16, 200);
    press(16, 1000);
    expect(acts).toEqual(["back", "pick"]);
  });

  it("presses far apart are each their own", () => {
    press(13, 1000);
    press(13, 1000);
    expect(acts).toEqual(["new", "new"]);
  });
});
