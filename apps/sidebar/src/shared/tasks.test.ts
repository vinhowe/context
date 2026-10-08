import { describe, expect, it } from "vitest";
import type { Draft } from "./events";
import { Model } from "./model";
import { freshColor, TASK_COLORS, timeIn, type Task } from "./tasks";

let n = 0;
function apply(m: Model, ...drafts: Draft[]): string[] {
  return drafts.map((d) => {
    const id = `E${String(n++).padStart(4, "0")}`;
    m.apply({ id, v: 1, at: new Date(Date.UTC(2026, 9, 8, 12, n)).toISOString(), actor: "you", device: "t", ...d });
    return id;
  });
}
const start = (color = 0, from: string | null = null): Draft => ({ type: "task", data: { color, from } });
const ids = (ts: Task[]) => ts.map((t) => t.id);

describe("the pedals' tasks", () => {
  it("F13 makes a task current; F16 twice leaves tasks altogether", () => {
    const m = new Model();
    const [a] = apply(m, start(1, "thread"));
    expect(m.tasks.current?.id).toBe(a);
    apply(m, { type: "back", data: {} });
    expect(m.tasks.current).toBeUndefined();
  });

  it("back to a picked task makes it current; the recent ones, most recently current first", () => {
    const m = new Model();
    const [a, b, c] = apply(m, start(), start(), start());
    apply(m, { type: "back", data: { task: a ?? "" } });
    expect(m.tasks.current?.id).toBe(a);
    expect(ids(m.tasks.recent())).toEqual([a, c, b]);
  });

  it("a task's time is the time it was current", () => {
    const m = new Model();
    const [a] = apply(m, start()); // the clock here moves a minute a fact
    apply(m, start(), { type: "back", data: { task: "E-none" } }, { type: "back", data: {} });
    expect(timeIn(m.tasks.get(a ?? "")!)).toBe(60_000);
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

  it("a dropped task is out of the list, and not current", () => {
    const m = new Model();
    const [a, b] = apply(m, start(), start());
    apply(m, { type: "drop", data: { task: b ?? "" } });
    expect(m.tasks.current).toBeUndefined();
    expect(ids(m.tasks.list())).toEqual([a]);
  });

  it("a new task's color is none of the last six tasks'", () => {
    const m = new Model();
    apply(m, ...[0, 1, 2, 3, 4, 5].map((c) => start(c)));
    for (const r of [0, 0.5, 0.99]) expect(freshColor(m.tasks, () => r)).toBeGreaterThanOrEqual(6);
    expect(freshColor(m.tasks, () => 0.99)).toBeLessThan(TASK_COLORS);
  });
});
