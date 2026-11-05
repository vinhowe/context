import { describe, expect, it } from "vitest";
import { newId } from "./ids";
import { Model, type Draft, type Ev } from "./model";
import { inverseOf } from "./undo";
import { weekAsks, weekOf } from "./weeks";

let clock = Date.parse("2026-11-08T15:00:00Z");
const stamp = (d: Draft): Ev => {
  clock += 1000;
  return { id: newId(clock), v: 1, at: new Date(clock).toISOString(), actor: "you", device: "test", ...d };
};
const run = (m: Model, ...drafts: Draft[]): Model => {
  for (const d of drafts) m.apply(stamp(d));
  return m;
};
const create = (entry: string): Draft => ({ type: "create", data: { entry, text: entry } });
const intend = (entry: string, more: { minutes?: number; off?: boolean } = {}, week = SUN): Draft => ({
  type: "intend",
  data: { entry, week, ...more },
});
const aims = (m: Model, week = SUN) => m.weeks.aimsOf(week).map((a) => [a.entry, a.minutes]);

const SUN = "2026-11-08";

describe("a week's aims", () => {
  it("keep the order they were set in; set again, the length changes, not the place", () => {
    const m = run(new Model(), create("blog"), create("cs452"), intend("blog"), intend("cs452"));
    run(m, intend("blog", { minutes: 480 }));
    expect(aims(m)).toEqual([
      ["blog", 480],
      ["cs452", undefined],
    ]);
  });

  it("off takes one off its week; another week has its own", () => {
    const m = run(new Model(), create("blog"), intend("blog"), intend("blog", {}, "2026-11-15"));
    run(m, intend("blog", { off: true }));
    expect([aims(m), aims(m, "2026-11-15")]).toEqual([[], [["blog", undefined]]]);
  });

  it("undo puts it back as it was", () => {
    const m = run(new Model(), create("blog"), intend("blog", { minutes: 60 }));
    const change = intend("blog", { off: true });
    const back = inverseOf([change], m) ?? [];
    run(m, change, ...back);
    expect(aims(m)).toEqual([["blog", 60]]);
  });

  it("ignores entries it doesn't know", () => {
    expect(aims(run(new Model(), intend("ghost")))).toEqual([]);
  });
});

describe("the week", () => {
  it("starts on Sunday", () => {
    expect([weekOf("2026-11-08"), weekOf("2026-11-11"), weekOf("2026-11-14")]).toEqual([SUN, SUN, SUN]);
    expect(weekOf("2026-11-15")).toBe("2026-11-15");
  });

  it("asks for its aims from 6pm Sunday until the day ends, while it has none", () => {
    const m = run(new Model(), create("blog"));
    expect(weekAsks(m, new Date(2026, 10, 8, 17, 59))).toBe(false);
    expect(weekAsks(m, new Date(2026, 10, 8, 18, 0))).toBe(true);
    expect(weekAsks(m, new Date(2026, 10, 9, 3, 59))).toBe(true);
    expect(weekAsks(m, new Date(2026, 10, 9, 4, 0))).toBe(false);
    run(m, intend("blog"));
    expect(weekAsks(m, new Date(2026, 10, 8, 19, 0))).toBe(false);
  });
});
