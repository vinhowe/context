import { describe, expect, it } from "vitest";
import { newId } from "$shared/ids";
import { type Model, stanceOf, type Draft } from "$shared/model";
import { unsortedOf } from "./unsorted";
import { localModel } from "$shared/livestore/local";

let clock = new Date(2026, 9, 9, 9).getTime();
function apply(m: Model, ...drafts: Draft[]): void {
  for (const d of drafts) {
    clock += 60_000;
    m.apply({ id: newId(clock), at: new Date(clock).toISOString(), actor: "you", device: "test", ...d });
  }
}
const create = (entry: string, ...threads: string[]): Draft[] => [
  { type: "create", data: { entry, text: entry } },
  ...threads.map((thread): Draft => ({ type: "file", data: { entry, thread } })),
];
const DAY = 86_400_000;

describe("Unsorted", () => {
  it("is what's in no thread from the last week: the hot first (4 and 5, or pinned overall), then the newest", () => {
    const m = localModel();
    apply(m, ...create("old"));
    clock += 8 * DAY;
    apply(m, ...create("t"), ...create("filed", "t"), ...create("a"), ...create("b"), ...create("c"));
    apply(m, { type: "feel", data: { entry: "a", stance: 5 } }, { type: "feel", data: { entry: "b", stance: 2 } });
    apply(m, { type: "pin", data: { entry: "c", thread: null, until: null } });
    expect(unsortedOf(m, clock).map((e) => e.id)).toEqual(["a", "c", "b"]);
  });
});

describe("stance", () => {
  it("is the entry's: filed in several threads, or none, it's the same everywhere", () => {
    const m = localModel();
    apply(m, ...create("t"), ...create("u"), ...create("both", "t", "u"), ...create("loose"));
    apply(m, { type: "feel", data: { entry: "both", stance: 4 } });
    apply(m, { type: "feel", data: { entry: "loose", stance: 5 } });
    const both = m.get("both");
    const loose = m.get("loose");
    if (!both || !loose) throw new Error("not made");
    expect(stanceOf(both)).toBe(4);
    apply(m, { type: "feel", data: { entry: "both", stance: 2 } });
    expect(stanceOf(both)).toBe(2);
    expect(stanceOf(loose)).toBe(5);
  });
});
