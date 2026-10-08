import { describe, expect, it } from "vitest";
import type { Draft } from "./events";
import { Model } from "./model";
import { freshColor, TASK_COLORS, timeIn } from "./tasks";

let n = 0;
function apply(m: Model, ...drafts: Draft[]): string[] {
  return drafts.map((d) => {
    const id = `E${String(n++).padStart(4, "0")}`;
    m.apply({ id, v: 1, at: new Date(Date.UTC(2026, 9, 8, 12, n)).toISOString(), actor: "you", device: "t", ...d });
    return id;
  });
}
const start = (color = 0, from: string | null = null): Draft => ({ type: "task", data: { color, from } });

describe("the pedals' tasks", () => {
  it("F13 stacks a task on the one you were in; F16 goes back down", () => {
    const m = new Model();
    const [a] = apply(m, start(1, "thread"));
    const [b] = apply(m, start(2));
    expect(m.tasks.current?.id).toBe(b);
    apply(m, { type: "back", data: {} });
    expect(m.tasks.current?.id).toBe(a);
    apply(m, { type: "back", data: {} });
    expect(m.tasks.current).toBeUndefined();
  });

  it("a task's time is the time it was current", () => {
    const m = new Model();
    const [a] = apply(m, start()); // the clock here moves a minute a fact
    apply(m, start(), { type: "back", data: {} }, { type: "back", data: {} });
    expect(timeIn(m.tasks.get(a ?? "") ?? ({ spans: [] } as never))).toBe(2 * 60_000);
  });

  it("back to a chosen task puts it on top", () => {
    const m = new Model();
    const [a, b] = apply(m, start(), start());
    apply(m, { type: "back", data: { task: a ?? "" } });
    expect(m.tasks.stack).toEqual([b, a]);
  });

  it("a name is an entry, not in No thread", () => {
    const m = new Model();
    const [t] = apply(m, start());
    apply(
      m,
      { type: "create", data: { entry: "nm", text: "check on l" } },
      { type: "name", data: { task: t ?? "", entry: "nm" } },
    );
    expect(m.tasks.current?.name).toBe("nm");
    expect(m.unfiled().map((e) => e.id)).not.toContain("nm");
  });

  it("a dropped task is off the stack and out of the list", () => {
    const m = new Model();
    const [a, b] = apply(m, start(), start());
    apply(m, { type: "drop", data: { task: b ?? "" } });
    expect(m.tasks.stack).toEqual([a]);
    expect(m.tasks.list().map((t) => t.id)).toEqual([a]);
  });

  it("a new task's color is none of the last six tasks'", () => {
    const m = new Model();
    apply(m, ...[0, 1, 2, 3, 4, 5].map((c) => start(c)));
    for (const r of [0, 0.5, 0.99]) expect(freshColor(m.tasks, () => r)).toBeGreaterThanOrEqual(6);
    expect(freshColor(m.tasks, () => 0.99)).toBeLessThan(TASK_COLORS);
  });
});
