import { describe, it, expect } from "vitest";
import { computeWake } from "./wake-compute.js";

const TZ = "America/Denver";
// A fixed "now": Wed 2026-07-15 19:58:59 MDT == 2026-07-16T01:58:59Z (UTC-6, DST).
const NOW = Date.parse("2026-07-16T01:58:59Z");

describe("computeWake", () => {
  it("relative offset in minutes", () => {
    expect(computeWake({ offset: "10 minutes" }, NOW, TZ)).toBe("2026-07-16T02:08:59Z");
  });

  it("relative offset, compound", () => {
    expect(computeWake({ offset: "1 week 2 days" }, NOW, TZ)).toBe("2026-07-25T01:58:59Z");
  });

  it("next weekday at a local time -> correct UTC (DST offset applied)", () => {
    // Next Sunday 20:00 MDT = 2026-07-19 20:00 -06:00 = 2026-07-20T02:00:00Z.
    expect(computeWake({ weekday: "sunday", time: "20:00" }, NOW, TZ)).toBe("2026-07-20T02:00:00Z");
  });

  it("weekday defaults to 09:00 when no time given", () => {
    // Next Monday (2026-07-20) 09:00 MDT = 15:00Z.
    expect(computeWake({ weekday: "monday" }, NOW, TZ)).toBe("2026-07-20T15:00:00Z");
  });

  it("same weekday whose time already passed rolls to next week", () => {
    // It's Wednesday 19:58 local; Wednesday 09:00 already passed -> +7 days.
    expect(computeWake({ weekday: "wednesday", time: "09:00" }, NOW, TZ)).toBe("2026-07-22T15:00:00Z");
  });

  it("time-of-day alone: future today stays today", () => {
    // 23:00 MDT today (2026-07-15) = 2026-07-16T05:00:00Z.
    expect(computeWake({ time: "23:00" }, NOW, TZ)).toBe("2026-07-16T05:00:00Z");
  });

  it("time-of-day alone: past today rolls to tomorrow", () => {
    // 09:00 already passed -> tomorrow 2026-07-16 09:00 MDT = 15:00Z.
    expect(computeWake({ time: "09:00" }, NOW, TZ)).toBe("2026-07-16T15:00:00Z");
  });

  it("offset + time: add days then snap to the time", () => {
    // Wed 2026-07-15 + 3 days = Sat 2026-07-18, at 09:00 MDT = 15:00Z (reading-resurface pattern).
    expect(computeWake({ offset: "3 days", time: "09:00" }, NOW, TZ)).toBe("2026-07-18T15:00:00Z");
  });

  it("explicit local datetime -> UTC", () => {
    expect(computeWake({ datetime: "2026-07-20 20:00" }, NOW, TZ)).toBe("2026-07-21T02:00:00Z");
  });

  it("honors a per-call tz override", () => {
    // 09:00 in UTC is just 09:00Z; tomorrow because 09:00 already passed relative to NOW.
    expect(computeWake({ time: "09:00", tz: "UTC" }, NOW, "America/Denver")).toBe("2026-07-16T09:00:00Z");
  });

  it("handles a standard-time date correctly (MST, UTC-7)", () => {
    const janNow = Date.parse("2026-01-15T12:00:00Z");
    // Next Sunday 2026-01-18 20:00 MST = 2026-01-19T03:00:00Z.
    expect(computeWake({ weekday: "sunday", time: "20:00" }, janNow, TZ)).toBe("2026-01-19T03:00:00Z");
  });

  it("rejects an empty spec and bad inputs", () => {
    expect(() => computeWake({}, NOW, TZ)).toThrow();
    expect(() => computeWake({ time: "25:00" }, NOW, TZ)).toThrow();
    expect(() => computeWake({ weekday: "funday" }, NOW, TZ)).toThrow();
    expect(() => computeWake({ offset: "soon" }, NOW, TZ)).toThrow();
  });
});
