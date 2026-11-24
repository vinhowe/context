import { describe, expect, it } from "vitest";
import { type Model, stanceOf, type Draft, type Ev } from "./model";
import { hereNow } from "./taskthreads";
import { inverseOf, isUndoable } from "./undo";
import { newId } from "./ids";
import { localModel } from "$shared/livestore/local";

let clock = Date.parse("2026-10-03T09:00:00Z");
const stamp = (d: Draft): Ev => {
  clock += 1000;
  return { id: newId(clock), at: new Date(clock).toISOString(), actor: "you", device: "test", ...d };
};
const apply = (m: Model, batch: Draft[]) => batch.forEach((d) => m.apply(stamp(d)));

/** What a person can see: the outline, texts, stances, pursuit state. */
function snapshot(m: Model) {
  const live = [...m.entries.values()].filter((e) => !e.deleted);
  return {
    threads: m
      .threads()
      .map((e) => e.id)
      .sort(), // which, not their order
    unfiled: m.unfiled().map((e) => e.id),
    entries: live
      .map((e) => ({
        id: e.id,
        text: e.text,
        state: e.state,
        outcome: e.outcome,
        members: m.members(e.id).map((x) => x.id),
        stance: stanceOf(e) ?? null,
      }))
      .sort((a, b) => (a.id < b.id ? -1 : 1)),
  };
}

function base(): Model {
  const m = localModel();
  apply(m, [
    { type: "create", data: { entry: "R", text: "Research" } },
    { type: "open", data: { entry: "R" } },
    { type: "create", data: { entry: "C", text: "Child" } },
    { type: "file", data: { entry: "C", thread: "R" } },
    { type: "open", data: { entry: "C" } },
    { type: "create", data: { entry: "e1", text: "first thought" } },
    { type: "file", data: { entry: "e1", thread: "R" } },
    { type: "feel", data: { entry: "e1", stance: 2 } },
  ]);
  return m;
}

/** Apply `action`, then its inverse: the visible state must be exactly as before. Then redo. */
function roundTrip(action: Draft[]) {
  const m = base();
  const before = snapshot(m);
  const inv = inverseOf(action, m);
  expect(inv).not.toBeNull();
  apply(m, action);
  const after = snapshot(m);
  expect(after).not.toEqual(before);
  const redo = inverseOf(inv!, m);
  apply(m, inv!);
  expect(snapshot(m)).toEqual(before);
  apply(m, redo!);
  expect(snapshot(m)).toEqual(after);
}

describe("inverseOf", () => {
  it("new entry (create + file + feel) ↔ delete / restore", () =>
    roundTrip([
      { type: "create", data: { entry: "n", text: "new" } },
      { type: "file", data: { entry: "n", thread: "R" } },
      { type: "feel", data: { entry: "n", stance: 4 } },
    ]));

  it("new sub-thread (create, file, open)", () =>
    roundTrip([
      { type: "create", data: { entry: "s", text: "Sub" } },
      { type: "file", data: { entry: "s", thread: "R" } },
      { type: "open", data: { entry: "s" } },
    ]));

  it("edit ↔ previous text", () => roundTrip([{ type: "edit", data: { entry: "e1", text: "changed" } }]));
  it("rename a thread", () => roundTrip([{ type: "edit", data: { entry: "R", text: "Research, renamed" } }]));
  it("file into another thread", () => roundTrip([{ type: "file", data: { entry: "e1", thread: "C" } }]));
  it("unfile keeps the felt stance on the way back", () =>
    roundTrip([{ type: "unfile", data: { entry: "e1", thread: "R" } }]));
  it("unfile and back leaves the entry's stance as it was (it's the entry's, not the filing's)", () => {
    const m = base();
    apply(m, [{ type: "feel", data: { entry: "e1", stance: 4 } }]);
    const before = snapshot(m);
    const inv = inverseOf([{ type: "unfile", data: { entry: "e1", thread: "R" } }], m);
    apply(m, [{ type: "unfile", data: { entry: "e1", thread: "R" } }]);
    apply(m, inv ?? []);
    expect(snapshot(m)).toEqual(before);
    expect(m.get("e1")?.stance).toEqual({ felt: 2, read: 4 });
  });
  it("move to another thread", () =>
    roundTrip([
      { type: "file", data: { entry: "e1", thread: "C" } },
      { type: "unfile", data: { entry: "e1", thread: "R" } },
    ]));
  it("feel ↔ the stance as it was", () => roundTrip([{ type: "feel", data: { entry: "e1", stance: 5 } }]));
  it("resolve a pursuit ↔ open", () => roundTrip([{ type: "resolve", data: { entry: "C", outcome: "done" } }]));

  it("deleting the thread you're in takes you out of it; undo brings it back", () => {
    const m = base();
    apply(m, [{ type: "task", data: { color: 0, from: null, name: "R" } }]);
    const inv = inverseOf([{ type: "delete", data: { entry: "R" } }], m)!;
    apply(m, [{ type: "delete", data: { entry: "R" } }]);
    expect(hereNow(m)).toBeUndefined();
    expect(m.threads().map((e) => e.id)).toEqual(["C"]); // its child stays rather than vanishing
    apply(m, inv);
    expect(
      m
        .threads()
        .map((e) => e.id)
        .sort(),
    ).toEqual(["C", "R"]);
    expect(hereNow(m)?.id).toBe("R");
  });

  it("navigation alone isn't something to undo; opening a plain entry has no inverse", () => {
    const m = base();
    expect(isUndoable([{ type: "task", data: { color: 0, from: null, name: "C" } }])).toBe(false);
    apply(m, [{ type: "create", data: { entry: "p", text: "plain" } }]);
    expect(inverseOf([{ type: "open", data: { entry: "p" } }], m)).toBeNull();
  });
});
