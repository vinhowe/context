import { describe, expect, it } from "vitest";
import { newId } from "$shared/ids";
import { Model, type Draft } from "$shared/model";
import { dayParts, rowPlansOf, topSections, type DayAt } from "./today";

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
  it("today: carried over first, and Also leaves out what's already shown", () => {
    const m = history();
    const parts = dayParts(m, when(SAT));
    expect(parts.carried.map((c) => c.entry)).toEqual(["A"]);
    expect(parts.also).toEqual([]); // A has an hour today, but it's carried over
    const top = topSections(m, parts, when(SAT), [m.get("C")!, m.get("A")!]);
    expect(ids(top.sections)).toEqual([
      ["carried", ["A"]],
      ["threads", ["C"]],
      ["unfiled", ["D"]],
    ]);
  });

  it("a day gone by: its plan, with where it went, and what else got time; nothing else", () => {
    const m = history();
    apply(m, commit("A", SAT));
    const parts = dayParts(m, when(FRI));
    const top = topSections(m, parts, when(FRI), [m.get("C")!]);
    expect(ids(top.sections)).toEqual([
      ["plan", ["A"]],
      ["also", ["B"]],
    ]);
    const rows = rowPlansOf(m, parts, when(FRI));
    expect(rows.get("A")).toEqual({
      outcome: undefined,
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
    const top = topSections(m, parts, when(SUN), [m.get("A")!, m.get("C")!]);
    expect(ids(top.sections)).toEqual([
      ["plan", ["B"]],
      ["suggested", ["C"]],
      ["threads", ["A"]],
      ["unfiled", ["D"]],
    ]);
  });
});

describe("pins due", () => {
  it("today only, after Suggested and before Threads, in their thread; each entry once, earlier winning", () => {
    const m = history();
    // p1 pinned in C and in A, both due; c1, due, but on today's plan.
    apply(m, ...create("p1", "C"), { type: "file", data: { entry: "p1", thread: "A" } });
    apply(m, pin("c1", "C", "2026-10-01"), pin("p1", "C", FRI), pin("p1", "A", SAT), commit("c1", SAT));
    const top = topSections(m, dayParts(m, when(SAT)), when(SAT), [m.get("C")!, m.get("A")!]);
    expect(ids(top.sections)).toEqual([
      ["carried", ["A"]],
      ["plan", ["c1"]],
      ["pins", ["p1"]],
      ["threads", ["C"]],
      ["unfiled", ["D"]],
    ]);
    expect(top.sections.find((s) => s.section === "pins")?.threads).toEqual(["C"]);
    expect([dayParts(m, when(FRI)).pins, dayParts(m, when(SUN)).pins]).toEqual([[], []]);
  });
});
