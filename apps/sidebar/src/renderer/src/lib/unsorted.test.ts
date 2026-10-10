import { describe, expect, it } from "vitest";
import { newId } from "$shared/ids";
import { Model, type Draft } from "$shared/model";
import { stanceHomes, stancesOf } from "./stance";
import { unsortedOf } from "./unsorted";

let clock = new Date(2026, 9, 9, 9).getTime();
function apply(m: Model, ...drafts: Draft[]): void {
  for (const d of drafts) {
    clock += 60_000;
    m.apply({ id: newId(clock), v: 1, at: new Date(clock).toISOString(), actor: "you", device: "test", ...d });
  }
}
const create = (entry: string, ...threads: string[]): Draft[] => [
  { type: "create", data: { entry, text: entry } },
  ...threads.map((thread): Draft => ({ type: "file", data: { entry, thread } })),
];
const DAY = 86_400_000;

describe("Unsorted", () => {
  it("is what's in no thread from the last week: the hot first (4 and 5, or pinned overall), then the newest", () => {
    const m = new Model();
    apply(m, ...create("old"));
    clock += 8 * DAY;
    apply(m, ...create("t"), ...create("filed", "t"), ...create("a"), ...create("b"), ...create("c"));
    apply(m, { type: "feel", data: { entry: "a", stance: 5 } }, { type: "feel", data: { entry: "b", stance: 2 } });
    apply(m, { type: "pin", data: { entry: "c", thread: null, until: null } });
    expect(unsortedOf(m, clock).map((e) => e.id)).toEqual(["a", "c", "b"]);
  });
});

describe("stance at Today", () => {
  it("is toward every thread an entry is in, or with none, overall", () => {
    const m = new Model();
    apply(m, ...create("t"), ...create("u"), ...create("both", "t", "u"), ...create("loose"));
    const both = m.get("both");
    const loose = m.get("loose");
    if (!both || !loose) throw new Error("not made");
    expect(stanceHomes(both, null, m)).toEqual(["t", "u"]);
    expect(stanceHomes(both, "t", m)).toEqual(["t"]);
    expect(stanceHomes(loose, null, m)).toEqual([null]);
  });

  it("shows each stance once: one when they agree, both when they differ", () => {
    const m = new Model();
    apply(m, ...create("t"), ...create("u"), ...create("both", "t", "u"));
    const restance = (thread: string, stance: 1 | 2 | 3 | 4 | 5): Draft => ({
      type: "restance",
      data: { entry: "both", thread, stance },
    });
    apply(m, restance("t", 4), restance("u", 4));
    const both = m.get("both");
    if (!both) throw new Error("not made");
    expect(stancesOf(both, null, m)).toEqual([4]);
    apply(m, restance("u", 2));
    expect(stancesOf(both, null, m)).toEqual([2, 4]);
  });
});
