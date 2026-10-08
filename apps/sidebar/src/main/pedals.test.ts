import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PedalAct } from "$shared/ipc";
import { pedalPresses } from "./pedals";

let acts: PedalAct[] = [];
let feed: (key: number, down: boolean) => void;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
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
  it("F13 once: a new task (its box opens), at once; twice: the box closes, unnamed", () => {
    press(13, 1000);
    press(13, 300);
    press(13, 1000);
    expect(acts).toEqual(["new", "new", "unnamed"]);
  });

  it("F16 once: the box to pick, at once; twice: it closes and goes back one", () => {
    press(16, 1000);
    press(16, 450);
    press(16, 1000);
    expect(acts).toEqual(["pick", "pick", "back"]);
  });

  it("a third press straight after starts over", () => {
    press(13, 100);
    press(13, 100);
    press(13, 1000);
    expect(acts).toEqual(["new", "unnamed", "new"]);
  });
});
