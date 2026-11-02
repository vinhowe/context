import { describe, expect, it } from "vitest";
import { Stopwatch } from "./stopwatch";

describe("a wait that counts only while its page is in front", () => {
  it("counts while in front, stands still while not, and carries on", () => {
    let now = 0;
    let front = true;
    const w = new Stopwatch(
      () => front,
      () => now,
    );
    w.tick();
    for (let i = 0; i < 8; i++) {
      now += 250;
      w.tick();
    }
    expect(w.elapsed).toBe(2000);
    front = false;
    for (let i = 0; i < 8; i++) {
      now += 250;
      w.tick();
    }
    expect(w.elapsed).toBe(2000);
    front = true;
    now += 250;
    expect(w.tick()).toBe(2250);
  });

  it("takes a long gap (timers slowed in the background) as a second at most", () => {
    let now = 0;
    const w = new Stopwatch(
      () => true,
      () => now,
    );
    w.tick();
    now += 60_000;
    expect(w.tick()).toBe(1000);
  });
});
