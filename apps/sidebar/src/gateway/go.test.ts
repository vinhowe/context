import { describe, expect, it } from "vitest";
import { type Model, type Draft } from "../shared/model";
import { go, type GoResult } from "./go";
import { localModel } from "$shared/livestore/local";

let n = 0;
function model(drafts: Draft[]): Model {
  const m = localModel();
  for (const d of drafts) {
    n++;
    const at = new Date(Date.UTC(2026, 9, 1, 0, 0, n)).toISOString();
    m.apply({ id: `E${String(n).padStart(25, "0")}`, at, actor: "you", device: "test", ...d });
  }
  return m;
}

const thread = (entry: string, text: string, parent?: string): Draft[] => [
  { type: "create", data: { entry, text } },
  { type: "open", data: { entry } },
  ...(parent ? [{ type: "file" as const, data: { entry, thread: parent } }] : []),
];

const AT = Date.UTC(2026, 9, 2);
const ran = (m: Model, path: string[], under: string | null = null, exact = false): GoResult =>
  go(m, { path, under, exact }, AT);
const where = (r: GoResult) => ("thread" in r ? r.thread : r);
const types = (r: GoResult) => ("facts" in r ? r.facts.map((f) => f.draft.type) : []);

const world = model([
  ...thread("SIDEBAR", "Sidebar"),
  ...thread("HOOK", "Claude hook", "SIDEBAR"),
  ...thread("SKILL", "Skill practice"),
  ...thread("SKATE", "Skate park"),
  ...thread("SECRET", "Secret plans"),
  { type: "private", data: { thread: "SECRET", on: true } },
  ...thread("OLD", "Old sidebar idea"),
  { type: "resolve", data: { entry: "OLD", outcome: "done" } },
]);

describe("going to a thread by name", () => {
  it("finds a whole title, any case, and switches to it (a task, as a pedal begins one)", () => {
    const r = ran(world, ["sidebar"]);
    expect(where(r)).toBe("SIDEBAR");
    expect(types(r)).toEqual(["task"]);
  });

  it("finds a thread by the starts of its words, finished ones only when nothing else does", () => {
    expect(where(ran(world, ["skill"]))).toBe("SKILL");
    expect(where(ran(world, ["old"]))).toBe("OLD");
  });

  it("asks when several start that way", () => {
    expect(ran(world, ["sk"])).toEqual({ ambiguous: ["Skate park", "Skill practice"].sort(), name: "sk" });
  });

  it("never asks between two of one name: where you are settles it, else the latest; the rest named", () => {
    const twins = model([
      ...thread("HOME", "Home"),
      ...thread("WORK", "Work"),
      ...thread("G1", "Groceries", "HOME"),
      ...thread("G2", "groceries", "WORK"),
    ]);
    const r = ran(twins, ["groceries"]);
    expect(where(r)).toBe("G2");
    expect("others" in r && r.others).toEqual(["in Home, 23 hours ago"]);
    expect(where(ran(twins, ["groceries"], null, true))).toBe("G2");
    expect(where(ran(twins, ["gro"]))).toBe("G2");
    const inHome = model([
      ...thread("HOME", "Home"),
      ...thread("WORK", "Work"),
      ...thread("G1", "Groceries", "HOME"),
      ...thread("G2", "Groceries", "WORK"),
      { type: "task", data: { color: 0, from: null, name: "HOME" } },
    ]);
    expect(where(ran(inHome, ["groceries"]))).toBe("G1");
  });

  it("finds a private thread only by its whole name", () => {
    expect(where(ran(world, ["secret plans"]))).toBe("SECRET");
    const r = ran(world, ["secret"]);
    expect("created" in r && r.created).toEqual(["secret"]);
  });

  it("makes a thread a name finds nothing for, opened, and goes there", () => {
    const r = ran(world, ["Taxes"]);
    expect(types(r)).toEqual(["create", "open", "task"]);
    expect("title" in r && r.title).toBe("Taxes");
  });

  it("quoted, a name finds only a whole title, else it's made", () => {
    expect(types(ran(world, ["Skill"], null, true))).toEqual(["create", "open", "task"]);
    expect(where(ran(world, ["Skill practice"], null, true))).toBe("SKILL");
  });

  it("walks a path, each name inside the one before, making what isn't there", () => {
    expect(where(ran(world, ["side", "claude"]))).toBe("HOOK");
    const r = ran(world, ["sidebar", "pedals", "f13"]);
    expect(types(r)).toEqual(["create", "file", "open", "create", "file", "open", "task"]);
    expect("created" in r && r.created).toEqual(["pedals", "f13"]);
  });

  it("looks inside a thread for #/name, and makes it there", () => {
    expect(where(ran(world, ["claude"], "SIDEBAR"))).toBe("HOOK");
    const r = ran(world, ["skill"], "SIDEBAR");
    expect("facts" in r && r.facts[1]?.draft).toEqual({ type: "file", data: { entry: where(r), thread: "SIDEBAR" } });
  });

  it("says nothing new when you're already there", () => {
    const m = model([...thread("A", "Alpha"), { type: "task", data: { color: 0, from: null, name: "A" } }]);
    expect(types(ran(m, ["alpha"]))).toEqual([]);
  });
});
