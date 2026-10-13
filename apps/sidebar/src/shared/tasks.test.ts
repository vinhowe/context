import { describe, expect, it } from "vitest";
import type { Draft } from "./events";
import { Model } from "./model";
import { freshColor, TASK_COLORS, timeIn, type Task } from "./tasks";
import { inverseOf, isUndoable } from "./undo";
import { ranOf } from "./counted";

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

/** At 2026-10-08 `h`:`m` local time (ISO). */
const T = (h: number, m = 0): string => new Date(2026, 9, 8, h, m).toISOString();
const DAY = "2026-10-08";

describe("one way of tracking (W11 to W14)", () => {
  it("alongside, a task joins those current; leaving one, the others stay", () => {
    const m = new Model();
    const [a, b] = apply(m, start(), start());
    apply(m, { type: "back", data: { task: a ?? "", alongside: true } });
    expect(ids(m.tasks.currents)).toEqual([b, a]);
    apply(m, { type: "leave", data: { task: b ?? "" } });
    expect(ids(m.tasks.currents)).toEqual([a]);
    expect(m.tasks.current?.id).toBe(a);
  });

  it("when is said after the fact too: the later word over the earlier, from its moment", () => {
    const m = new Model();
    const [a] = apply(m, { type: "task", data: { color: 0, from: null, at: T(10) } });
    apply(
      m,
      { type: "leave", data: { task: a ?? "", at: T(16) } },
      { type: "leave", data: { task: a ?? "", at: T(15) } },
    );
    expect(m.tasks.current).toBeUndefined();
    expect(timeIn(m.tasks.get(a ?? "")!)).toBe(5 * 3600_000); // "I stopped at 3", said over "at 4"
  });

  it("a row runs while a task named by it is current, sharing the clock with the others current", () => {
    const m = new Model();
    apply(
      m,
      { type: "create", data: { entry: "Blog", text: "Blog" } },
      { type: "create", data: { entry: "Mail", text: "Mail" } },
    );
    const [blog] = apply(m, { type: "task", data: { color: 0, from: null, at: T(10) } });
    const [mail] = apply(m, { type: "task", data: { color: 1, from: null, at: T(11) } });
    apply(
      m,
      { type: "name", data: { task: blog ?? "", entry: "Blog" } },
      { type: "name", data: { task: mail ?? "", entry: "Mail" } },
      { type: "back", data: { task: blog ?? "", at: T(11, 30), alongside: true } },
    );
    // Blog 10:00 to 11:00 alone; Mail from 11:00, and Blog alongside it from 11:30, the two sharing.
    expect(ranOf(m, DAY, "Blog")).toEqual([
      { from: 600, to: 660 },
      { from: 690, share: 2 },
    ]);
    expect(ranOf(m, DAY, "Mail")).toEqual([
      { from: 660, to: 690 },
      { from: 690, share: 2 },
    ]);
  });

  it("undone, a row's start puts the tasks back as they were from its moment (W14)", () => {
    const m = new Model();
    const [a, b] = apply(
      m,
      { type: "task", data: { color: 0, from: null, at: T(9) } },
      { type: "task", data: { color: 1, from: null, at: T(9, 30) } },
    );
    const batch: Draft[] = [{ type: "back", data: { task: a ?? "", at: T(10), alongside: true } }];
    expect(isUndoable(batch)).toBe(false);
    expect(isUndoable(batch, { tasks: true })).toBe(true);
    const back = inverseOf(batch, m) ?? [];
    apply(m, ...batch);
    expect(ids(m.tasks.currents)).toEqual([b, a]);
    apply(m, ...back);
    expect(ids(m.tasks.currents)).toEqual([b]);
    expect(timeIn(m.tasks.get(a ?? "")!)).toBe(30 * 60_000); // 9:00 to 9:30, and nothing since
  });

  it("a row finished leaves what was started for it, alongside or not (W12)", () => {
    const m = new Model();
    apply(
      m,
      { type: "create", data: { entry: "Blog", text: "Blog" } },
      { type: "create", data: { entry: "Mail", text: "Mail" } },
    );
    const [blog] = apply(m, { type: "task", data: { color: 0, from: null, at: T(10), name: "Blog" } });
    const [mail] = apply(m, { type: "task", data: { color: 1, from: null, at: T(11), name: "Mail", alongside: true } });
    expect(m.tasks.finished("Blog", T(12))).toEqual([{ type: "leave", data: { task: blog, at: T(12) } }]);
    const left = m.tasks.finished("Mail", T(12));
    expect(left).toEqual([{ type: "leave", data: { task: mail, at: T(12) } }]);
    apply(m, ...left);
    expect(ids(m.tasks.currents)).toEqual([blog]);
    expect(ranOf(m, DAY, "Mail")).toEqual([{ from: 660, to: 720, share: 2 }]);
  });
});
