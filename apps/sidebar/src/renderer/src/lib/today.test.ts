import { describe, expect, it } from "vitest";
import { newId } from "$shared/ids";
import { weekOf } from "$shared/weeks";
import { Model, type Draft } from "$shared/model";
import { areasIn } from "./areas";
import { rowPlansOf } from "./dayrowplans";
import { dayParts, kindOf, threadsTop, topSections as sectionsOf, type DayAt, type DayParts } from "./today";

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
const pin = (entry: string, thread: string, until: string): Draft => ({ type: "pin", data: { entry, thread, until } });
/** Today's sections, then the threads view's (as they were at Today before it had its own view). */
const topSections = (m: Model, parts: DayParts, at: DayAt) => {
  const day = sectionsOf(m, parts, at);
  const threads = threadsTop(m, at, areasIn(m, at.today));
  return { sections: [...day.sections, ...(kindOf(at.day, at.today) === "past" ? [] : threads.sections)] };
};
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
  it("today: yesterday's open line offered after the Plan, and Also leaves out what's already shown", () => {
    const m = history();
    const parts = dayParts(m, when(SAT));
    expect(parts.yesterday.map((c) => c.entry)).toEqual(["A"]);
    expect(parts.also).toEqual([]); // A has an hour today, but it's offered from yesterday
    const top = topSections(m, parts, when(SAT));
    expect(ids(top.sections)).toEqual([
      ["yesterday", ["A"]],
      // (The threads view: every thread by attention, whatever the day shows.)
      // A had your attention today; B and C were each come back to one day, and C was written in
      // last (an hour in B yesterday doesn't hold it).
      ["recent", ["A", "C", "B"]],
      ["areas", ["A", "B", "C"]],
      ["unfiled", ["D"]],
    ]);
  });

  it("today: what's done is out of the Plan, under Done; a later day keeps it all in the Plan", () => {
    const m = history();
    const done = (entry: string, day: string): Draft => ({ type: "mark", data: { entry, day, outcome: "done" } });
    apply(m, commit("B", SAT), commit("C", SAT), done("B", SAT), commit("B", SUN), done("B", SUN));
    const today = dayParts(m, when(SAT));
    expect([today.plan.map((i) => i.entry), today.done.map((i) => i.entry)]).toEqual([["C"], ["B"]]);
    const sections = sectionsOf(m, today, when(SAT)).sections;
    expect(ids(sections).slice(0, 3)).toEqual([
      ["plan", ["C"]],
      ["yesterday", ["A"]],
      ["done", ["B"]],
    ]);
    const later = dayParts(m, when(SUN));
    expect([later.plan.map((i) => i.entry), later.done]).toEqual([["B"], []]);
  });

  it("a day gone by: its plan, with where it went, what else got time, and its log", () => {
    const m = history();
    apply(m, commit("A", SAT));
    const parts = dayParts(m, when(FRI));
    const top = topSections(m, parts, when(FRI));
    expect(ids(top.sections)).toEqual([
      ["plan", ["A"]],
      ["also", ["B"]],
      ["log", ["c1", "D", "a1", "wrote on fri"]], // everything written that day, as written
    ]);
    const rows = rowPlansOf(m, parts, when(FRI));
    expect(rows.get("A")).toEqual({
      outcome: undefined,
      plain: true, // (not made a to-do: no circle)
      details: [{ text: "moved to today" }],
      aim: "a1",
      wrote: { title: "wrote on fri", more: 0 },
    });
    expect(rows.get("B")?.details[0]?.text).toBe("1h");
  });

  it("a later day: its plan and what opens by then, then everything else", () => {
    const m = history();
    apply(m, { type: "schedule", data: { entry: "C", opens: SUN } }, commit("B", SUN));
    const parts = dayParts(m, when(SUN));
    const top = topSections(m, parts, when(SUN));
    expect(ids(top.sections)).toEqual([
      ["plan", ["B"]],
      ["suggested", ["C"]],
      ["recent", ["A", "B", "C"]],
      ["areas", ["A", "B", "C"]], // C too, waiting: By area is every area
      ["unfiled", ["D"]],
    ]);
  });
});

describe("pins due", () => {
  it("today only, after Suggested and before Recent, in their thread; each entry once, earlier winning", () => {
    const m = history();
    // p1 pinned in C and in A, both due; c1, due, but on today's plan.
    apply(m, ...create("p1", "C"), { type: "file", data: { entry: "p1", thread: "A" } });
    apply(m, pin("c1", "C", "2026-10-01"), pin("p1", "C", FRI), pin("p1", "A", SAT), commit("c1", SAT));
    const top = topSections(m, dayParts(m, when(SAT)), when(SAT));
    expect(ids(top.sections)).toEqual([
      ["plan", ["c1"]],
      ["yesterday", ["A"]],
      ["pins", ["p1"]],
      ["log", ["p1"]], // written today: in the log as well
      ["recent", ["A", "C", "B"]],
      ["areas", ["A", "C", "B"]],
      ["unfiled", ["D"]],
    ]);
    expect(top.sections.find((s) => s.section === "pins")?.threads).toEqual(["C"]);
    expect([dayParts(m, when(FRI)).pins, dayParts(m, when(SUN)).pins]).toEqual([[], []]);
  });
});

describe("the week's lines", () => {
  it("in the week, not in the log as well", () => {
    const m = history();
    apply(m, ...create("W"), { type: "buffer", data: { thread: "W", span: "week", of: weekOf(SAT) } });
    apply(m, ...create("l1", "W"), ...create("n1"));
    const top = topSections(m, dayParts(m, when(SAT)), when(SAT));
    const of = (s: string) => ids(top.sections).find(([n]) => n === s)?.[1];
    expect([of("week"), of("log")]).toEqual([["l1"], ["n1"]]);
  });
});
