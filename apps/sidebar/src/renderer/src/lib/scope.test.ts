import { describe, expect, it } from "vitest";
import { type Model, type Draft } from "$shared/model";
import { parseFilter, type Filter } from "./filter";
import { filingsIn, insideOf, matching, scopeWords, type Filing } from "./scope";
import { localModel } from "$shared/livestore/local";

/** Facts, a minute apart from 9:00. */
function modelOf(...drafts: Draft[]): Model {
  const m = localModel();
  drafts.forEach((d, i) =>
    m.apply({
      id: `E${String(i).padStart(3, "0")}`,

      at: `2026-10-01T09:${String(i).padStart(2, "0")}:00.000Z`,
      actor: "you",
      device: "test",
      ...d,
    }),
  );
  return m;
}
const create = (entry: string): Draft => ({ type: "create", data: { entry, text: entry } });
const file = (entry: string, thread: string): Draft => ({ type: "file", data: { entry, thread } });
const feel = (entry: string, stance: 1 | 2 | 3 | 4 | 5): Draft => ({ type: "feel", data: { entry, stance } });
const pin = (entry: string, thread: string | null): Draft => ({ type: "pin", data: { entry, thread, until: null } });

// Research holds a and Sub (a thread holding b, and Research again: a loop); c is filed in both
// Research (5) and Sub (2); d is in no thread; e, in Other, is pinned overall.
const m = modelOf(
  create("Research"),
  create("Sub"),
  create("Other"),
  create("a"),
  create("b"),
  create("c"),
  create("d"),
  create("e"),
  file("Sub", "Research"),
  file("Research", "Sub"),
  file("a", "Research"),
  feel("a", 4),
  file("b", "Sub"),
  file("c", "Research"),
  feel("c", 5),
  file("c", "Sub"),
  feel("c", 2),
  file("e", "Other"),
  pin("e", null),
  pin("b", "Sub"),
);

const rows = (fs: Filing[]): string[] => fs.map((f) => `${f.entry.id}@${f.thread ?? ""}`);
const f = (line: string): Filter => {
  const r = parseFilter(line);
  if ("error" in r) throw new Error(r.error);
  return r;
};

describe("where a filter looks", () => {
  it("finds the threads inside a thread, each once, though containment loops", () => {
    expect(insideOf(m, "Research")).toEqual(["Research", "Sub"]);
    expect(insideOf(m, "Sub")).toEqual(["Sub", "Research"]);
  });

  it("/ in a thread: its filings and its sub-threads', one row per filing, oldest first", () => {
    expect(rows(filingsIn(m, { place: "Research", deep: true }))).toEqual([
      "Research@Sub",
      "Sub@Research",
      "a@Research",
      "b@Sub",
      "c@Research",
      "c@Sub",
    ]);
  });

  it("g/ in a thread: only its own", () => {
    expect(rows(filingsIn(m, { place: "Research", deep: false }))).toEqual([
      "Sub@Research",
      "a@Research",
      "c@Research",
    ]);
  });

  it("/ at Today: every filing, every loose entry, and what's pinned overall, as pinned overall", () => {
    const all = rows(filingsIn(m, { place: null, deep: true }));
    expect(all).toEqual([
      "Research@Sub",
      "Sub@Research",
      "a@Research",
      "b@Sub",
      "c@Research",
      "c@Sub",
      "d@",
      "e@Other",
      "e@",
    ]);
  });

  it("g/ at Today: only what's in no thread", () => {
    expect(rows(filingsIn(m, { place: null, deep: false }))).toEqual(["d@"]);
  });

  it("at Today, an entry whose only thread is deleted is in no thread; a deleted entry is gone", () => {
    const gone = modelOf(create("T"), create("x"), create("y"), file("x", "T"), file("y", "T"), {
      type: "delete",
      data: { entry: "T" },
    });
    gone.apply({
      id: "E999",

      at: "2026-10-01T10:00:00.000Z",
      actor: "you",
      device: "test",
      type: "delete",
      data: { entry: "y" },
    });
    expect(rows(filingsIn(gone, { place: null, deep: true }))).toEqual(["x@"]);
  });

  it("matches by stance and per-filing pin, deduplicating each entry once (preferring non-buffer threads)", () => {
    const deep = filingsIn(m, { place: "Research", deep: true });
    expect(rows(matching(m, f("#>=4"), deep))).toEqual(["a@Research"]);
    expect(rows(matching(m, f("#<=2"), deep))).toEqual(["c@Research"]);
    expect(rows(matching(m, f("#pin"), deep))).toEqual(["b@Sub"]);
    expect(rows(matching(m, f("#1-5 #pin"), deep))).toEqual(["a@Research", "b@Sub", "c@Research"]);
    const today = filingsIn(m, { place: null, deep: true });
    expect(rows(matching(m, f("#pin"), today))).toEqual(["b@Sub", "e@"]);
    expect(rows(matching(m, f("=e"), today))).toEqual(["Research@Sub", "e@Other"]);
    expect(rows(matching(m, f("=c"), today))).toEqual(["Research@Sub", "c@Research"]);
  });

  it("prefers a non-buffer topic thread over a day buffer when an entry is filed in both", () => {
    const bm = modelOf(
      create("Day"),
      { type: "buffer", data: { thread: "Day", span: "day", of: "2026-12-02" } },
      create("research"),
      create("note"),
      file("note", "Day"),
      file("note", "research"),
    );
    const today = filingsIn(bm, { place: null, deep: true });
    expect(rows(matching(bm, f("note"), today))).toEqual(["note@research"]);
  });

  it("says where it looks", () => {
    expect(scopeWords("Research", true)).toBe("in Research and inside");
    expect(scopeWords("Research", false)).toBe("in Research only");
    expect(scopeWords(undefined, true)).toBe("everywhere");
    expect(scopeWords(undefined, false)).toBe("in no thread");
  });
});
