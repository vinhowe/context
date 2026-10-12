import { describe, expect, it } from "vitest";
import type { DayItem } from "$shared/plan";
import {
  alsoRow,
  carriedRow,
  commitWords,
  dayTitle,
  notOn,
  onPlan,
  pastLimit,
  pastRow,
  plannedRow,
  progress,
  spentOf,
  suggestedRow,
  todayChip,
} from "./plantext";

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

  it("on a day gone by, say where an unsettled one went", () => {
    const fri = "2026-10-02";
    expect(pastRow(item({ outcome: "done" }), 0, SAT, fri).details).toEqual([]);
    expect(pastRow(item(), 0, SAT, SAT).details).toEqual([{ text: "moved to today" }]);
    expect(pastRow(item({ limit: 30 }), 10, undefined, SAT).details).toEqual([
      { text: "10 of 30m", warn: false },
      { text: "not done" },
    ]);
  });

  it("show the time spent on Also, without a circle", () => {
    expect(alsoRow(111)).toEqual({
      unplanned: true,
      details: [{ text: "1h 51m", title: "Time spent in it that day" }],
    });
  });

  it("add up in the header", () => {
    expect(progress([item({ outcome: "done" }), item(), item({ outcome: "skipped" })])).toBe("1 of 3 done");
  });

  it("leave time for an app out: it's never done, and has no circle to settle", () => {
    expect(progress([item({ outcome: "done" }), item({ app: "instagram" })])).toBe("1 of 1 done");
    expect(plannedRow(item({ app: "instagram", limit: 15 }), 0).unplanned).toBe(true);
    expect(plannedRow(item({ limit: 15 }), 0).unplanned).toBeUndefined();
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

  it("name the day's plan, with the details and the aim", () => {
    expect(onPlan(SAT, SAT, {})).toBe("On today's plan");
    expect(onPlan(SAT, SAT, { limit: 45, at: "15:00", aim: "outline the first three sections" })).toBe(
      "On today's plan, 45m at 15:00: outline the first three sections",
    );
    expect(onPlan("2026-10-04", SAT, { aim: "draft" })).toBe("On tomorrow's plan: draft");
    expect(onPlan("2026-10-06", SAT, {})).toBe("On the plan for Tue");
    expect(notOn(SAT, SAT)).toBe("Not today");
    expect(notOn("2026-10-06", SAT)).toBe("Not on Tue");
  });

  it("title the header by the day", () => {
    expect(dayTitle(SAT, SAT)).toBe("Today, Sat Oct 3");
    expect(dayTitle("2026-10-02", SAT)).toBe("Yesterday, Fri Oct 2");
    expect(dayTitle("2026-10-04", SAT)).toBe("Tomorrow, Sun Oct 4");
    expect(dayTitle("2026-10-01", SAT)).toBe("Thu Oct 1");
    expect(dayTitle("2025-12-31", "2026-01-01")).toBe("Yesterday, Wed Dec 31, 2025");
  });
});
