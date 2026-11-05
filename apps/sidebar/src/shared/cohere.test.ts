import { describe, expect, it } from "vitest";
import { coheredOn } from "./cohere";
import { Model, type Draft } from "./model";
import { inverseOf } from "./undo";
import { newId } from "./ids";

let clock = Date.parse("2026-10-28T15:00:00Z");
function apply(m: Model, ...drafts: Draft[]): void {
  for (const d of drafts) {
    clock += 1000;
    m.apply({ id: newId(clock), v: 1, at: new Date(clock).toISOString(), actor: "you", device: "test", ...d });
  }
}
const DAY = "2026-10-28";
const cohere = (entry: string, off = false): Draft => ({
  type: "cohere",
  data: off ? { entry, day: DAY, off: true } : { entry, day: DAY },
});

function entries(): Model {
  const m = new Model();
  apply(m, ...["a", "b", "c"].map((e): Draft => ({ type: "create", data: { entry: e, text: e } })));
  return m;
}

describe("cohere", () => {
  it("holds several a day, in the order first cohered; off takes one back", () => {
    const m = entries();
    apply(m, cohere("b"), cohere("a"), cohere("c"), cohere("a", true), cohere("b"));
    expect(coheredOn(m, DAY)).toEqual(["b", "c"]);
    expect(coheredOn(m, "2026-10-29")).toEqual([]);
  });

  it("leaves out what's deleted, and what the model doesn't know", () => {
    const m = entries();
    apply(m, cohere("a"), cohere("zz"), { type: "delete", data: { entry: "a" } });
    expect(coheredOn(m, DAY)).toEqual([]);
  });

  it("is undone by the inverse fact", () => {
    const m = entries();
    const on = [cohere("a")];
    const back = inverseOf(on, m) ?? [];
    apply(m, ...on);
    expect(coheredOn(m, DAY)).toEqual(["a"]);
    apply(m, ...back);
    expect(coheredOn(m, DAY)).toEqual([]);
  });
});
