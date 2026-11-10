import { describe, expect, it } from "vitest";
import { newId } from "$shared/ids";
import { weekOf } from "$shared/weeks";
import { Model, type Draft } from "$shared/model";
import { areasIn } from "./areas";
import { rowPlansOf } from "./dayrowplans";
import { dayParts, threadsTop, topSections, type DayAt, type Part } from "./today";

const FRI = "2026-10-02";
const SAT = "2026-10-03";
const SUN = "2026-10-04";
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

describe("any day", () => {
  it("today: the Plan, then yesterday's open line offered, then what's done", () => {
    const m = history();
    const done = (entry: string, day: string): Draft => ({ type: "mark", data: { entry, day, outcome: "done" } });
    apply(m, commit("B", SAT), commit("C", SAT), done("B", SAT), commit("B", SUN), done("B", SUN));
    const today = dayParts(m, when(SAT));
    expect([today.plan.map((i) => i.entry), today.done.map((i) => i.entry)]).toEqual([["C"], ["B"]]);
    expect(ids(topSections(m, today, when(SAT)).sections)).toEqual([
      ["plan", ["C"]],
      ["yesterday", ["A"]],
      ["done", ["B"]],
    ]);
    const later = dayParts(m, when(SUN));
    expect([later.plan.map((i) => i.entry), later.done]).toEqual([["B"], []]);
  });

  it("a day gone by: its plan, with where it went", () => {
    const m = history();
    apply(m, commit("A", SAT));
    const parts = dayParts(m, when(FRI));
    expect(ids(topSections(m, parts, when(FRI)).sections)).toEqual([["plan", ["A"]]]);
    expect(rowPlansOf(m, parts, when(FRI)).get("A")).toEqual({
      outcome: undefined,
      plain: true, // (not made a to-do: no circle)
      details: [{ text: "moved to today" }],
      aim: "a1",
      wrote: { title: "wrote on fri", more: 0 },
    });
  });

  it("a later day: its plan only", () => {
    const m = history();
    apply(m, { type: "schedule", data: { entry: "C", opens: SUN } }, commit("B", SUN));
    expect(ids(topSections(m, dayParts(m, when(SUN)), when(SUN)).sections)).toEqual([["plan", ["B"]]]);
  });
});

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

describe("a day's other parts", () => {
  it("the week's and the month's buffers, and the log: everything else written that day", () => {
    const m = history();
    apply(m, ...create("W"), { type: "buffer", data: { thread: "W", span: "week", of: weekOf(SAT) } });
    apply(m, ...create("l1", "W"), ...create("n1"));
    const parts = dayParts(m, when(SAT));
    const of = (part: Part) => ids(topSections(m, parts, when(SAT), part).sections);
    expect(of("week")).toEqual([["week", ["l1"]]]);
    expect(of("month")).toEqual([]);
    expect(of("log")).toEqual([["log", ["n1"]]]); // (the week's line is in the week, not here too)
    expect(ids(topSections(m, dayParts(m, when(FRI)), when(FRI), "log").sections)).toEqual([
      ["log", ["c1", "D", "a1", "wrote on fri"]], // as written
    ]);
  });
});
