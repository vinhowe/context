import { describe, expect, it } from "vitest";
import { gone, spent } from "./overlay";
import { dayOf, totalOf, withLook } from "./today";

const at = (h: number, m = 0) => new Date(2026, 9, 13, h, m).getTime();
const look = (id: string, app: string, from: number, to: number) => ({ id, app, from, to, over: false });

describe("today's time on an app", () => {
  it("adds up every tab's looks on the app, less the page's own, and nothing of other apps", () => {
    let t = withLook(undefined, look("a", "X", at(10), at(10, 5)), at(10, 5));
    t = withLook(t, look("b", "X", at(11), at(11, 2)), at(11, 2));
    t = withLook(t, look("c", "YouTube", at(12), at(12, 30)), at(12, 30));
    t = withLook(t, look("a", "X", at(10), at(10, 6)), at(13)); // said again: the latest stands
    expect(totalOf(t, "X", null, at(13)) / 60_000).toBe(8);
    expect(totalOf(t, "X", "b", at(13)) / 60_000).toBe(6);
    expect(totalOf(t, "YouTube", null, at(13)) / 60_000).toBe(30);
  });

  it("starts again at 4am", () => {
    expect(dayOf(at(3, 59))).toBe("2026-10-12");
    expect(dayOf(at(4))).toBe("2026-10-13");
    const t = withLook(undefined, look("a", "X", at(3), at(3, 30)), at(3, 30));
    expect(totalOf(t, "X", null, at(4, 1))).toBe(0);
  });

  it("says it plainly", () => {
    expect([spent(40_000), spent(23 * 60_000), spent(65 * 60_000), spent(120 * 60_000)]).toEqual([
      "40s",
      "23m",
      "1h 5m",
      "2h",
    ]);
  });

  it("gets worse with the day's time: none for five minutes, the worst from an hour", () => {
    expect([4, 5, 32.5, 60, 90].map((m) => gone(m * 60_000))).toEqual([0, 0, 0.5, 1, 1]);
  });
});
