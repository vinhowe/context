import { describe, expect, it } from "vitest";
import type { CanvasItem } from "$shared/canvas";
import { newId } from "$shared/ids";
import { Model, type Draft } from "$shared/model";
import { canvasStarting, dueSoon, needsStart } from "./duesoon";

const AT = "2026-10-13T18:00:00.000Z";
const TODAY = "2026-10-13"; // a Tuesday

function add(m: Model, d: Draft): void {
  m.apply({ id: newId(), v: 1, at: AT, actor: d.type === "canvas" ? "canvas" : "you", device: "t", ...d });
}
function log(...drafts: Draft[]): Model {
  const m = new Model();
  for (const d of drafts) add(m, d);
  return m;
}
const item = (n: number, due: string | null, more: Partial<CanvasItem> = {}): Draft => ({
  type: "canvas",
  data: {
    item: `assignment-${String(n)}`,
    course: "452",
    courseName: "CS 401: Database Systems",
    title: `Assignment ${String(n)}`,
    due,
    url: `https://canvas.test/${String(n)}`,
    submitted: false,
    ...more,
  },
});
const take = (n: number, entry: string): Draft[] => [
  { type: "create", data: { entry, text: `Assignment ${String(n)}` } },
  { type: "take", data: { item: `assignment-${String(n)}`, entry } },
];
const ids = (rows: { entry: { id: string }; due: string }[]) => rows.map((r) => [r.entry.id, r.due]);

describe("Canvas's items before they ask", () => {
  it("within the week and not started: needing a start; started: time to start; never submitted, gone or muted", () => {
    const m = log(
      item(1, "2026-10-16T05:59:59Z"), // Thu 15: starts Mon 12, so it's time
      item(2, "2026-10-21T05:59:59Z"), // Tue 20: starts Sat 17, so it needs a start
      item(3, "2026-10-31T05:59:59Z"), // past the week
      item(4, "2026-10-21T05:59:59Z", { submitted: true }),
      item(5, "2026-10-21T05:59:59Z", { gone: true }),
      item(6, "2026-10-20T05:59:59Z", { course: "522", courseName: "CS 502" }),
    );
    expect(ids(canvasStarting(m, TODAY))).toEqual([["canvas:assignment-1", "2026-10-15"]]);
    expect(ids(needsStart(m, TODAY))).toEqual([
      ["canvas:assignment-6", "2026-10-19"],
      ["canvas:assignment-2", "2026-10-20"],
    ]);
    add(m, { type: "mute", data: { course: "522", on: true } });
    expect(ids(needsStart(m, TODAY))).toEqual([["canvas:assignment-2", "2026-10-20"]]);
  });

  it("taken up with a start of yours (>): due soon, not needing one; done here, neither", () => {
    const m = log(item(2, "2026-10-21T05:59:59Z"), ...take(2, "e2"));
    expect(ids(needsStart(m, TODAY))).toEqual([["e2", "2026-10-20"]]);
    add(m, { type: "schedule", data: { entry: "e2", opens: "2026-10-16" } });
    expect([ids(needsStart(m, TODAY)), ids(dueSoon(m, TODAY))]).toEqual([[], [["e2", "2026-10-20"]]]);
    add(m, { type: "resolve", data: { entry: "e2", outcome: "done" } });
    expect([ids(needsStart(m, TODAY)), ids(dueSoon(m, TODAY))]).toEqual([[], []]);
  });

  it("yours: due soon until its start day comes", () => {
    const m = log(
      { type: "create", data: { entry: "a", text: "a" } },
      { type: "due", data: { entry: "a", day: "2026-10-20" } },
    );
    expect(ids(dueSoon(m, TODAY))).toEqual([["a", "2026-10-20"]]);
    expect(ids(dueSoon(m, "2026-10-17"))).toEqual([]);
  });
});
