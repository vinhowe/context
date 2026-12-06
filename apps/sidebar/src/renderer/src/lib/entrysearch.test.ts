import { describe, expect, it } from "vitest";
import { newId } from "$shared/ids";
import { type Model, type Draft } from "$shared/model";
import { searchEntries } from "./entrysearch";
import { localModel } from "$shared/model";

let clock = Date.parse("2026-10-14T12:00:00.000Z");
function log(...drafts: Draft[]): Model {
  const m = localModel();
  for (const d of drafts) {
    clock += 60_000;
    m.apply({ id: newId(clock), at: new Date(clock).toISOString(), actor: "you", device: "t", ...d });
  }
  return m;
}
const entry = (id: string, text: string, thread?: string): Draft[] => [
  { type: "create", data: { entry: id, text } },
  ...(thread ? [{ type: "file", data: { entry: id, thread } } as Draft] : []),
];
const ids = (m: Model, q: string, here?: string) =>
  searchEntries(m, q, { ...(here ? { here } : {}), hidden: new Set() }).map((f) => f.entry.id);

describe("finding an entry by what it says", () => {
  it("every word must be in it; its first line beats its body; exactly its first line beats both", () => {
    const m = log(
      ...entry("body", "notes\nwe should check the pantry"),
      ...entry("first", "check the pantry first"),
      ...entry("exact", "pantry"),
      ...entry("other", "buy milk"),
    );
    expect(ids(m, "pantry")).toEqual(["exact", "first", "body"]);
    expect(ids(m, "check pantry")).toEqual(["first", "body"]);
  });
  it("the same words: the one in the thread you're in first, then the newest", () => {
    const m = log(
      ...entry("G", "Groceries"),
      ...entry("W", "Work"),
      ...entry("w1", "call the bank", "W"),
      ...entry("g1", "call the bank", "G"),
      ...entry("w2", "call the bank", "W"),
    );
    expect(ids(m, "bank", "G")).toEqual(["g1", "w2", "w1"]);
    expect(ids(m, "bank")).toEqual(["w2", "g1", "w1"]);
  });
  it("with nothing typed: the thread's own, newest first", () => {
    const m = log(
      ...entry("G", "Groceries"),
      ...entry("a", "milk", "G"),
      ...entry("b", "eggs", "G"),
      ...entry("c", "else"),
    );
    expect(ids(m, "", "G")).toEqual(["b", "a"]);
  });
  it("ranks named threads ahead of unnamed bullets at the same match tier", () => {
    const m = log(
      { type: "create", data: { entry: "res", text: "research" } },
      { type: "title", data: { entry: "res", title: "research" } },
      ...entry("note", "research notes from today"),
      ...entry("exact_bullet", "research"),
    );
    expect(ids(m, "research")).toEqual(["res", "exact_bullet", "note"]);
  });
});
