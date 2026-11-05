import { describe, expect, it } from "vitest";
import { dealOn } from "./deal";
import { Model, type Draft } from "./model";
import { newId } from "./ids";

let clock = Date.parse("2026-10-28T15:00:00Z");
function apply(m: Model, ...drafts: Draft[]): void {
  for (const d of drafts) {
    clock += 1000;
    m.apply({ id: newId(clock), v: 1, at: new Date(clock).toISOString(), actor: "you", device: "test", ...d });
  }
}
const DAY = "2026-10-28";
const entry = (id: string, thread?: string): Draft[] => [
  { type: "create", data: { entry: id, text: id } },
  ...(thread ? [{ type: "file", data: { entry: id, thread } } satisfies Draft] : []),
];

describe("the day's deck", () => {
  it("is what's in the thread called coherence and in threads inside it, not crossed off or cohered", () => {
    const m = new Model();
    apply(
      m,
      { type: "create", data: { entry: "C", text: "Coherence" } },
      ...entry("a", "C"),
      ...entry("S", "C"),
      ...entry("b", "S"),
      ...entry("c", "C"),
      ...entry("d", "C"),
      ...entry("elsewhere"),
      { type: "cross", data: { entry: "c", on: true } },
      { type: "cohere", data: { entry: "d", day: DAY } },
    );
    expect(dealOn(m, DAY).sort()).toEqual(["a", "b"]);
    expect(dealOn(m, "2026-10-29").sort()).toEqual(["a", "b", "d"]);
  });

  it("is in an order that holds for the day", () => {
    const m = new Model();
    apply(
      m,
      { type: "create", data: { entry: "C", text: "coherence" } },
      ...["a", "b", "c", "d", "e"].flatMap((e) => entry(e, "C")),
    );
    expect(dealOn(m, DAY)).toEqual(dealOn(m, DAY));
    expect(dealOn(m, DAY)).toHaveLength(5);
  });
});
