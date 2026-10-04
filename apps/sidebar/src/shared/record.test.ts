import { describe, expect, it } from "vitest";
import { Model, type Draft } from "./model";
import { alsoOn, movedTo, wroteOn } from "./record";
import { newId } from "./ids";

const SAT = "2026-10-03";
let clock = 0;
const at = (h: number, min = 0) => (clock = new Date(2026, 9, 3, h, min).getTime());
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

describe("what a day held", () => {
  it("also: threads with real time that weren't on the plan, most first", () => {
    const m = new Model();
    at(9);
    apply(m, ...create("A"), ...create("B"), ...create("C"), { type: "commit", data: { entry: "A", day: SAT } });
    apply(m, { type: "focus", data: { thread: "A" } });
    at(10);
    apply(m, { type: "focus", data: { thread: "B" } });
    at(10, 5);
    apply(m, { type: "focus", data: { thread: "C" } });
    const now = new Date(2026, 9, 3, 11, 0).getTime();
    expect(alsoOn(m, SAT, now)).toEqual([{ entry: "C", minutes: 54 }]); // A planned, B under 10m
  });

  it("wrote: entries written in it that day, apart from the aim", () => {
    const m = new Model();
    clock = new Date(2026, 9, 2, 22, 0).getTime();
    apply(m, ...create("T"), ...create("old", "T"));
    at(9);
    apply(m, ...create("aim", "T"), { type: "commit", data: { entry: "T", day: SAT, aim: "aim" } });
    apply(m, ...create("drafted 2 of 3", "T"));
    expect(wroteOn(m, "T", SAT).map((e) => e.id)).toEqual(["drafted 2 of 3"]);
  });

  it("moved to: the next day it was committed to", () => {
    const m = new Model();
    apply(
      m,
      ...create("T"),
      { type: "commit", data: { entry: "T", day: "2026-10-01" } },
      { type: "commit", data: { entry: "T", day: "2026-10-04" } },
      { type: "commit", data: { entry: "T", day: SAT } },
    );
    expect(movedTo(m, "T", "2026-10-01")).toBe(SAT);
    expect(movedTo(m, "T", "2026-10-04")).toBeUndefined();
  });
});
