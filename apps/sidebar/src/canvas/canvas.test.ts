import { describe, expect, it } from "vitest";
import type { CanvasItem } from "../shared/canvas";
import { newId } from "../shared/ids";
import { Model } from "../shared/model";
import { factsFor } from "./facts";
import { itemOf } from "./read";

const BASE = "https://canvas.test";
const WINDOW = { from: "2026-10-07", to: "2026-10-27" };

const said = (title: string, due: string, more: Partial<CanvasItem> = {}): CanvasItem => ({
  item: `assignment-${title}`,
  course: "452",
  courseName: "CS 401: Database Systems",
  title,
  due,
  url: `${BASE}/courses/452/assignments/1`,
  submitted: false,
  ...more,
});

/** The sync's facts, applied as the hub would have them. */
function applied(m: Model, read: CanvasItem[]): string[] {
  const facts = factsFor(m, read, WINDOW);
  for (const f of facts)
    m.apply({ id: f.id, v: 1, at: new Date().toISOString(), actor: "canvas", device: "canvas", ...f.draft });
  return facts.map((f) =>
    f.draft.type === "canvas" ? `${f.draft.data.title}${f.draft.data.gone ? " gone" : ""}` : f.draft.type,
  );
}

describe("the Canvas sync's facts", () => {
  it("are only canvas facts: what's new, what changed, and what's gone from the days read", () => {
    const m = new Model();
    const a = said("A", "2026-10-16T05:59:59Z");
    const b = said("B", "2026-10-20T05:59:59Z");
    expect(applied(m, [a, b])).toEqual(["A", "B"]);
    expect(applied(m, [a, b])).toEqual([]); // nothing new: nothing written
    expect(applied(m, [{ ...a, due: "2026-10-17T05:59:59Z" }, b])).toEqual(["A"]);
    expect(applied(m, [b])).toEqual(["A gone"]);
    expect(m.canvas.items.get("assignment-A")?.gone).toBe(true);
  });

  it("leave alone what's known but due outside the days read", () => {
    const m = new Model();
    applied(m, [said("Far", "2026-12-01T06:59:59Z")]);
    expect(applied(m, [])).toEqual([]);
  });

  it("have ids fixed by the item and how many times it was said, so a twin sync writes each once", () => {
    const m = new Model();
    const a = said("A", "2026-10-16T05:59:59Z");
    const [first] = factsFor(m, [a], WINDOW);
    expect(factsFor(m, [a], WINDOW)[0]?.id).toBe(first?.id);
    applied(m, [a]);
    const [second] = factsFor(m, [{ ...a, submitted: true }], WINDOW);
    expect(second?.id).not.toBe(first?.id);
    expect(second?.id.length).toBeLessThanOrEqual(64);
  });

  it("never touch anything of yours", () => {
    const m = new Model();
    m.apply({
      id: newId(),
      v: 1,
      at: "2026-10-13T18:00:00Z",
      actor: "you",
      device: "t",
      type: "create",
      data: { entry: "e", text: "x" },
    });
    const facts = factsFor(m, [said("A", "2026-10-16T05:59:59Z")], WINDOW);
    expect(facts.every((f) => f.draft.type === "canvas")).toBe(true);
  });
});

describe("reading Canvas's planner", () => {
  const raw = {
    plannable_type: "assignment",
    plannable_id: 1472697,
    course_id: 35462,
    context_name: "CS 401: Database Systems",
    html_url: "/courses/35462/assignments/1472697",
    plannable_date: "2026-10-16T05:59:59Z",
    submissions: { submitted: false, excused: false },
    planner_override: null,
    plannable: { id: 1472697, title: "Review AI DB Projects", due_at: "2026-10-16T05:59:59Z" },
  };

  it("keeps an item as Canvas says it, with its whole address", () => {
    expect(itemOf(BASE, raw)).toEqual({
      item: "assignment-1472697",
      course: "35462",
      courseName: "CS 401: Database Systems",
      title: "Review AI DB Projects",
      due: "2026-10-16T05:59:59Z",
      url: `${BASE}/courses/35462/assignments/1472697`,
      submitted: false,
    });
  });

  it("counts excused, or ticked off in Canvas's planner, as submitted", () => {
    expect(itemOf(BASE, { ...raw, submissions: { excused: true } })?.submitted).toBe(true);
    expect(itemOf(BASE, { ...raw, planner_override: { marked_complete: true } })?.submitted).toBe(true);
  });

  it("leaves out what isn't work, and what isn't an item at all", () => {
    expect(itemOf(BASE, { ...raw, plannable_type: "announcement" })).toBeUndefined();
    expect(itemOf(BASE, { ...raw, plannable: { title: 5 } })).toBeUndefined();
    expect(itemOf(BASE, "nope")).toBeUndefined();
  });
});
