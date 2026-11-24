import { describe, expect, it } from "vitest";
import { newId } from "./ids";
import { type Model, type Draft, type Ev } from "./model";
import { inverseOf } from "./undo";
import { inThreadOrder, movedIn, placedIn } from "./threadorder";
import { localModel } from "$shared/livestore/local";

let clock = Date.parse("2026-11-08T15:00:00Z");
const stamp = (d: Draft): Ev => {
  clock += 1000;
  return { id: newId(clock), at: new Date(clock).toISOString(), actor: "you", device: "test", ...d };
};
const run = (m: Model, ...drafts: Draft[]): Model => {
  for (const d of drafts) m.apply(stamp(d));
  return m;
};
const write = (entry: string): Draft[] => [
  { type: "create", data: { entry, text: entry } },
  { type: "file", data: { entry, thread: "T" } },
];
const order = (...ids: string[]): Draft => ({ type: "order", data: { thread: "T", order: ids } });
const shown = (m: Model) => inThreadOrder(m, "T", m.members("T")).map((e) => e.id);
const thread = (): Model =>
  run(
    localModel(),
    { type: "create", data: { entry: "T", text: "T" } },
    { type: "open", data: { entry: "T" } },
    ...write("a"),
    ...write("b"),
    ...write("c"),
  );

describe("a thread in your order", () => {
  it("reads as written until something's moved", () => {
    expect(shown(thread())).toEqual(["a", "b", "c"]);
  });

  it("then in the order said; what's written since comes after it", () => {
    const m = run(thread(), order("c", "a", "b"), ...write("d"));
    expect(shown(m)).toEqual(["c", "a", "b", "d"]);
  });

  it("an empty order: as written again", () => {
    expect(shown(run(thread(), order("c", "a", "b"), order()))).toEqual(["a", "b", "c"]);
  });

  it("moving swaps a row with the next one shown, skipping what isn't (crossed off, private)", () => {
    expect(movedIn(["a", "b", "c"], ["a", "c"], "a", 1)).toEqual(["c", "b", "a"]);
    expect(movedIn(["a", "b", "c"], ["a", "b", "c"], "c", -1)).toEqual(["a", "c", "b"]);
    expect(movedIn(["a", "b", "c"], ["a", "b", "c"], "c", 1)).toBeUndefined();
    expect(movedIn(["a", "b", "c"], ["a", "c"], "b", 1)).toBeUndefined();
  });

  it("one undo puts the order back as it was", () => {
    const m = run(thread(), order("b", "a", "c"));
    const change = order("c", "b", "a");
    run(m, change, ...(inverseOf([change], m) ?? []));
    expect(shown(m)).toEqual(["b", "a", "c"]);
    const first = run(thread(), order("b", "a", "c"));
    expect(inverseOf([order("b", "a", "c")], thread())).toEqual([order()]);
    expect(shown(first)).toEqual(["b", "a", "c"]);
  });
});

describe("a new row in place (placedIn)", () => {
  const all = ["a", "b", "c"];
  it("goes after the row, before it, or first", () => {
    expect(placedIn(all, "n", "a", false)).toEqual(["a", "n", "b", "c"]);
    expect(placedIn(all, "n", "b", true)).toEqual(["a", "n", "b", "c"]);
    expect(placedIn(all, "n", null, true)).toEqual(["n", "a", "b", "c"]);
  });
  it("says nothing where it comes last anyway, or the row isn't there", () => {
    expect(placedIn(all, "n", "c", false)).toBeUndefined();
    expect(placedIn(all, "n", null, false)).toBeUndefined();
    expect(placedIn([], "n", null, true)).toBeUndefined();
    expect(placedIn(all, "n", "x", false)).toBeUndefined();
  });
});
