import { describe, expect, it } from "vitest";
import { newId } from "$shared/ids";
import { weekOf } from "$shared/weeks";
import { type Model, type Draft } from "$shared/model";
import { areasIn } from "./areas";
import { largestThreads, liveEntryCount, logOf, threadsTop, type DayAt } from "./today";
import { localModel } from "$shared/model";

const FRI = "2026-10-02";
const SAT = "2026-10-03";
let clock = 0;
const at = (d: number, h: number, min = 0) => (clock = new Date(2026, 9, d, h, min).getTime());
function apply(m: Model, ...drafts: Draft[]): void {
  for (const d of drafts) {
    clock += 1000;
    m.apply({ id: newId(clock), at: new Date(clock).toISOString(), actor: "you", device: "test", ...d });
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
const ids = (sections: { section: string; entries: { id: string }[] }[]) =>
  sections.filter((s) => s.entries.length).map((s) => [s.section, s.entries.map((e) => e.id)]);

/** Yesterday: A planned (aim "a1") and left unsettled, B opened. Today, a1 edited. C is a thread
 *  only written in; D, an entry in no thread. */
function history(): Model {
  const m = localModel();
  at(2, 8);
  apply(m, ...create("A"), ...create("B"), ...create("C"), ...create("c1", "C"), ...create("D"));
  apply(m, ...create("a1", "A"), commit("A", FRI, "a1"), ...create("wrote on fri", "A"));
  at(2, 9);
  apply(m, { type: "open", data: { entry: "B" } });
  at(3, 9);
  apply(m, { type: "edit", data: { entry: "a1", text: "a1, edited" } });
  return m;
}
const when = (day: string): DayAt => ({ day, today: SAT, now: new Date(2026, 9, 3, 10, 0).getTime() });

describe("the threads view", () => {
  it("every thread by attention, then by area, then what's in no thread", () => {
    const m = history();
    const top = threadsTop(m, when(SAT), areasIn(m, SAT));
    // A had your attention today; B and C were each come back to one day, and C was written in
    // last (opening B yesterday doesn't hold it, but puts it ahead of C by area).
    expect(ids(top.sections)).toEqual([
      ["recent", ["A", "C", "B"]],
      ["areas", ["A", "B", "C"]],
      ["unfiled", ["D"]],
    ]);
  });

  it("largest mode ranks live addressable threads by direct live entry count, excluding local bullets and deleted entries", () => {
    const m = history();
    // Add 3 entries to C (now 4 total), delete 1 (now 3 live); add a named nested sub-thread Csub with 2 entries,
    // and an untitled local bullet under A with 4 sub-bullets (must stay excluded as non-addressable).
    apply(
      m,
      ...create("c2", "C"),
      ...create("c3", "C"),
      ...create("c4", "C"),
      { type: "delete", data: { entry: "c4" } },
      ...create("Csub", "C"),
      { type: "title", data: { entry: "Csub", title: "Agents" } },
      ...create("cs1", "Csub"),
      ...create("cs2", "Csub"),
      ...create("localBullet", "A"),
      ...create("lb1", "localBullet"),
      ...create("lb2", "localBullet"),
      ...create("lb3", "localBullet"),
      ...create("lb4", "localBullet"),
    );
    const areas = areasIn(m, SAT);
    // C has 4 live members (c1, c2, c3, Csub), A has 3 (a1, wrote on fri, localBullet), Csub has 2, B has 0.
    expect(largestThreads(m, areas).map((e) => [e.id, liveEntryCount(m, e.id)])).toEqual([
      ["C", 4],
      ["A", 3],
      ["Csub", 2],
      ["B", 0],
    ]);
    // Hidden entries are omitted from both the list and direct counts (tied at 3, A wins on newer activity).
    expect(
      largestThreads(m, areas, new Set(["Csub"])).map((e) => [e.id, liveEntryCount(m, e.id, new Set(["Csub"]))]),
    ).toEqual([
      ["A", 3],
      ["C", 3],
      ["B", 0],
    ]);
    const top = threadsTop(m, when(SAT), areas, { sort: "largest" });
    expect(ids(top.sections)).toEqual([
      ["largest", ["C", "A", "Csub", "B"]],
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
