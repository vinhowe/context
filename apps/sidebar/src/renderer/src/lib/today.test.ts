import { describe, expect, it } from "vitest";
import { newId } from "$shared/ids";
import { weekOf } from "$shared/weeks";
import { Model, type Draft } from "$shared/model";
import { areasIn } from "./areas";
import { logOf, threadsTop, type DayAt } from "./today";

const FRI = "2026-10-02";
const SAT = "2026-10-03";
let clock = 0;
const at = (d: number, h: number, min = 0) => (clock = new Date(2026, 9, d, h, min).getTime());
function apply(m: Model, ...drafts: Draft[]): void {
  for (const d of drafts) {
    clock += 1000;
    m.apply({ id: newId(clock), v: 1, at: new Date(clock).toISOString(), actor: "you", device: "test", ...d });
  }
}
const create = (entry: string, thread?: string): Draft[] => [
  { type: "create", data: { entry, text: entry } },
  ...(thread ? [{ type: "file", data: { entry, thread } } as Draft] : []),
];
const commit = (entry: string, day: string, aim?: string): Draft => ({
  type: "commit",
  data: { entry, day, ...(aim ? { aim } : {}) },
});
const focus = (thread: string): Draft => ({ type: "focus", data: { thread } });
const ids = (sections: { section: string; entries: { id: string }[] }[]) =>
  sections.filter((s) => s.entries.length).map((s) => [s.section, s.entries.map((e) => e.id)]);

/** Yesterday: A planned (aim "a1") and left unsettled, an hour in B. Today, an hour in A. C is
 *  a thread with no time; D, an entry in no thread. */
function history(): Model {
  const m = new Model();
  at(2, 8);
  apply(m, ...create("A"), ...create("B"), ...create("C"), ...create("c1", "C"), ...create("D"));
  apply(m, ...create("a1", "A"), commit("A", FRI, "a1"), ...create("wrote on fri", "A"));
  at(2, 9);
  apply(m, focus("B"));
  at(2, 10);
  apply(m, { type: "unfocus", data: { thread: "B" } });
  at(3, 9);
  apply(m, focus("A"));
  return m;
}
const when = (day: string): DayAt => ({ day, today: SAT, now: new Date(2026, 9, 3, 10, 0).getTime() });

describe("the threads view", () => {
  it("every thread by attention, then by area, then what's in no thread", () => {
    const m = history();
    const top = threadsTop(m, when(SAT), areasIn(m, SAT));
    // A had your attention today; B and C were each come back to one day, and C was written in
    // last (an hour in B yesterday doesn't hold it).
    expect(ids(top.sections)).toEqual([
      ["recent", ["A", "C", "B"]],
      ["areas", ["A", "B", "C"]],
      ["unfiled", ["D"]],
    ]);
  });
});

describe("the day's log", () => {
  it("everything written that day, as written, but what's in a week's or month's thread", () => {
    const m = history();
    apply(m, ...create("W"), { type: "buffer", data: { thread: "W", span: "week", of: weekOf(SAT) } });
    apply(m, ...create("l1", "W"), ...create("n1"));
    expect(logOf(m, SAT).map((e) => e.id)).toEqual(["n1"]);
    expect(logOf(m, FRI).map((e) => e.id)).toEqual(["c1", "D", "a1", "wrote on fri"]);
  });
});
