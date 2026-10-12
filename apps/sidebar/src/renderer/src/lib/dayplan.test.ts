import { describe, expect, it } from "vitest";
import { newId } from "$shared/ids";
import { Model, type Draft } from "$shared/model";
import { isRow, type Line } from "./lines";
import { budgetNote, dayInTime, timesOf, withPlanMarks } from "./dayplan";

const DAY = "2026-10-03";
const at = (h: number, min = 0) => new Date(2026, 9, 3, h, min).getTime();

function model(...drafts: Draft[]): Model {
  const m = new Model();
  let clock = at(7);
  for (const d of drafts) {
    clock += 1000;
    m.apply({ id: newId(clock), v: 1, at: new Date(clock).toISOString(), actor: "you", device: "test", ...d });
  }
  return m;
}

const planned = (entry: string, limit: number, time?: string): Draft[] => [
  { type: "create", data: { entry, text: entry } },
  { type: "commit", data: { entry, day: DAY, limit, ...(time ? { at: time } : {}) } },
];

describe("the Plan as a budget (working on the plan)", () => {
  it("a row running says so and what's left of it; one said otherwise, what was said", () => {
    const m = model(
      ...planned("Blog", 240),
      ...planned("Read", 60),
      { type: "start", data: { entry: "Blog", day: DAY, at: "10:00" } },
      { type: "estimate", data: { entry: "Read", day: DAY, left: 20, at: "09:00" } },
    );
    const t = dayInTime(m, DAY, at(12));
    expect(timesOf("Blog", t).map((d) => d.text)).toEqual(["running", "2h left (of 4h)"]);
    expect(timesOf("Read", t).map((d) => d.text)).toEqual(["20m left (of 1h)"]);
  });

  it("with nothing to count against (no length, nothing said of what's left), only running", () => {
    const m = model(...planned("Call Sam", 0), { type: "start", data: { entry: "Call Sam", day: DAY, at: "10:00" } });
    expect(timesOf("Call Sam", dayInTime(m, DAY, at(11)))).toEqual([{ text: "running" }]);
  });

  it("run past what was said: over, in amber", () => {
    const m = model(...planned("Blog", 60), { type: "start", data: { entry: "Blog", day: DAY, at: "10:00" } });
    expect(timesOf("Blog", dayInTime(m, DAY, at(11, 20)))).toEqual([
      { text: "running" },
      { text: "20m over (of 1h)", warn: true },
    ]);
  });

  it("the heading says what's planned against the day left, in amber when that's more", () => {
    const m = model(...planned("Blog", 240), ...planned("Read", 60));
    expect(budgetNote(dayInTime(m, DAY, at(12)))).toEqual({ text: "5h planned, 10h of the day left", warn: false });
    expect(budgetNote(dayInTime(m, DAY, at(19)))).toEqual({ text: "5h planned, 3h of the day left", warn: true });
  });

  it("too much before a time is a line above it, in amber", () => {
    const m = model(...planned("Blog", 120), ...planned("Lunch", 45, "12:00"));
    const t = dayInTime(m, DAY, at(11));
    const rows = ["Blog", "Lunch"].map((id) => ({ key: id, depth: 0, section: "plan", entry: m.get(id) }) as Line);
    const marks = withPlanMarks({ before: new Map(), after: [] }, rows, t).before;
    const lunch = rows.findIndex((r) => isRow(r) && r.entry.id === "Lunch");
    expect(marks.get(lunch)).toContainEqual({ key: "over:Lunch", over: "Before Lunch: 2h planned, 1h until 12:00" });
  });
});
