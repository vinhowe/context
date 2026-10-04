import { describe, expect, it } from "vitest";
import type { DayItem } from "$shared/plan";
import { carriedRow, commitWords, pastLimit, plannedRow, progress, spentOf, suggestedRow, todayChip } from "./plantext";

const SAT = "2026-10-03";
const item = (more: Partial<DayItem> = {}): DayItem => ({ entry: "a", choice: "in", since: "", ...more });

describe("a limit as it fills", () => {
  it("is just the limit until something's spent, then spent of limit", () => {
    expect(spentOf(0, 60)).toBe("1h");
    expect(spentOf(25, 45)).toBe("25 of 45m");
    expect(spentOf(2, 1)).toBe("2 of 1m");
    expect(spentOf(25, 60)).toBe("25m of 1h");
    expect(spentOf(65, 90)).toBe("1h 5m of 1h 30m");
  });
});

describe("Today's rows", () => {
  it("show the time and the limit on the plan, amber once it's spent and not done", () => {
    expect(plannedRow(item(), 0)).toEqual({ details: [] });
    expect(plannedRow(item({ at: "15:00", limit: 30 }), 10).details).toEqual([
      { text: "15:00" },
      { text: "10 of 30m", warn: false },
    ]);
    expect(plannedRow(item({ limit: 30 }), 30).details[0]?.warn).toBe(true);
    expect(plannedRow(item({ limit: 30, outcome: "done" }), 45)).toEqual({
      outcome: "done",
      details: [{ text: "45 of 30m", warn: false }],
    });
  });

  it("say which day something was carried from, or put off until", () => {
    expect(carriedRow({ ...item(), day: "2026-10-02" }, SAT).details).toEqual([
      { text: "yesterday", title: "Planned for yesterday" },
    ]);
    expect(suggestedRow({ entry: "a", opens: "2026-09-29" }, SAT).details).toEqual([
      { text: "Tue", title: "Put off until Tue" },
    ]);
  });

  it("add up in the header", () => {
    expect(progress([item({ outcome: "done" }), item(), item({ outcome: "skipped" })])).toBe("1 of 3 done");
  });
});

describe("a thread's chip", () => {
  it("says today, with the time and the limit, or how it went", () => {
    expect(todayChip(item(), 0)).toEqual({ text: "today", warn: false });
    expect(todayChip(item({ at: "15:00" }), 0).text).toBe("today at 15:00");
    expect(todayChip(item({ at: "15:00", limit: 60 }), 25).text).toBe("today at 15:00, 25m of 1h");
    expect(todayChip(item({ limit: 1 }), 2)).toEqual({ text: "today, 2 of 1m", warn: true });
    expect(todayChip(item({ limit: 1, outcome: "done" }), 2)).toEqual({
      text: "done today",
      outcome: "done",
      warn: false,
    });
  });
});

describe("words", () => {
  it("for the mode line and c's flash", () => {
    expect(pastLimit(60, "Blog outline")).toBe("Past your 1h on Blog outline");
    expect(commitWords({})).toBe("");
    expect(commitWords({ limit: 60, at: "15:00" })).toBe("1h at 15:00");
    expect(commitWords({ at: "09:00" })).toBe("at 09:00");
  });
});
