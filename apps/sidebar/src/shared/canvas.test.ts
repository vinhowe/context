import { describe, expect, it } from "vitest";
import { comingUp, courseShort, type CanvasItem } from "./canvas";
import { pastDue } from "./due";
import { newId } from "./ids";
import { Model, type Draft } from "./model";

const AT = "2026-10-13T18:00:00.000Z";
const TODAY = "2026-10-13";

function add(m: Model, d: Draft): void {
  m.apply({ id: newId(), v: 1, at: AT, actor: d.type === "canvas" ? "canvas" : "you", device: "t", ...d });
}

/** The facts applied in order (Canvas's said by the Canvas sync, the rest by you). */
function log(...drafts: Draft[]): Model {
  const m = new Model();
  for (const d of drafts) add(m, d);
  return m;
}

const data = (n: number, due: string | null, more: Partial<CanvasItem> = {}): CanvasItem => ({
  item: `assignment-${String(n)}`,
  course: "452",
  courseName: "CS 401: Database Systems",
  title: `Assignment ${String(n)}`,
  due,
  url: `https://canvas.test/courses/452/assignments/${String(n)}`,
  submitted: false,
  ...more,
});
const item = (n: number, due: string | null, more: Partial<CanvasItem> = {}): Draft => ({
  type: "canvas",
  data: data(n, due, more),
});

describe("what's coming up from Canvas", () => {
  it("is what's due in the next two weeks, by course, soonest first; nothing submitted, gone or muted", () => {
    const m = log(
      item(1, "2026-10-16T05:59:59Z"), // Thu 15, 11:59pm
      item(2, "2026-10-14T05:59:59Z"),
      item(3, "2026-10-30T05:59:59Z"), // past the two weeks
      item(4, "2026-10-12T05:59:59Z"), // gone by
      item(5, "2026-10-15T05:59:59Z", { submitted: true }),
      item(6, "2026-10-15T05:59:59Z", { gone: true }),
      item(7, "2026-10-15T05:59:59Z", { course: "522", courseName: "CS 502" }),
      item(8, null),
    );
    expect(comingUp(m, TODAY).map((c) => [c.course, c.items.map((i) => i.item)])).toEqual([
      ["452", ["assignment-2", "assignment-1"]],
      ["522", ["assignment-7"]],
    ]);
    add(m, { type: "mute", data: { course: "522", on: true } });
    expect(comingUp(m, TODAY).map((c) => c.course)).toEqual(["452"]);
  });

  it("drops an item done here, and follows Canvas when it moves a due date", () => {
    const m = log(
      item(1, "2026-10-16T05:59:59Z"),
      { type: "create", data: { entry: "e1", text: "Assignment 1" } },
      { type: "take", data: { item: "assignment-1", entry: "e1" } },
      item(1, "2026-11-20T06:59:59Z"),
    );
    expect(comingUp(m, TODAY)).toEqual([]);
    add(m, item(1, "2026-10-16T05:59:59Z"));
    expect(comingUp(m, TODAY)[0]?.items.length).toBe(1);
    add(m, { type: "resolve", data: { entry: "e1", outcome: "done" } });
    expect(comingUp(m, TODAY)).toEqual([]);
  });

  it("calls a course by its code", () => {
    expect(courseShort(data(1, null))).toBe("CS 401");
  });
});

describe("a plan that no longer fits a due date", () => {
  const taken = (...more: Draft[]) =>
    log(
      item(1, "2026-10-16T05:59:59Z"),
      { type: "create", data: { entry: "e1", text: "Assignment 1" } },
      { type: "take", data: { item: "assignment-1", entry: "e1" } },
      ...more,
    );

  it("is planned for a day after it's due, or put off until after it", () => {
    expect(pastDue(taken({ type: "commit", data: { entry: "e1", day: "2026-10-15" } }), "e1", TODAY)).toBeUndefined();
    expect(pastDue(taken({ type: "commit", data: { entry: "e1", day: "2026-10-16" } }), "e1", TODAY)).toBe(
      "2026-10-15",
    );
    const later = taken({ type: "schedule", data: { entry: "e1", opens: "2026-10-19" } });
    expect(pastDue(later, "e1", TODAY)).toBe("2026-10-15");
  });

  it("isn't, once it's submitted", () => {
    const m = taken(
      { type: "commit", data: { entry: "e1", day: "2026-10-16" } },
      item(1, "2026-10-16T05:59:59Z", { submitted: true }),
    );
    expect(pastDue(m, "e1", TODAY)).toBeUndefined();
  });
});
