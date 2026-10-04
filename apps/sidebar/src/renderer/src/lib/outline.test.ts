import { describe, expect, it } from "vitest";
import { Model, type Entry, type Visit } from "$shared/model";
import {
  arrivalKey,
  buildLayout,
  buildRootLayout,
  buildRows,
  rootDayBreak,
  rootTimeBreak,
  type Section,
} from "./outline";

/** Entries written at the given times. */
function modelAt(written: [string, string][]): Model {
  const m = new Model();
  written.forEach(([entry, at], i) =>
    m.apply({
      id: `E${String(i)}`,
      v: 1,
      at,
      actor: "you",
      device: "test",
      type: "create",
      data: { entry, text: entry },
    }),
  );
  return m;
}

/** Entries a, b, c…, written a day apart. */
const model = (...ids: string[]): Model => modelAt(ids.map((id, i) => [id, `2026-10-0${String(i + 1)}T15:00:00.000Z`]));

/** A local time of day on Oct 1 (or `days` later), as the log stores it. */
const at = (h: number, m: number, days = 0): string => new Date(2026, 9, 1 + days, h, m).toISOString();

function rowsOf(m: Model, sections: [Section, string[]][]) {
  const get = (id: string): Entry => m.get(id)!;
  return buildRows(
    m,
    undefined,
    sections.map(([section, ids]) => ({ section, entries: ids.map(get) })),
    [],
  );
}

describe("Today's outline", () => {
  const m = model("a", "b", "c", "d");

  it("heads each section where it starts, and says what's waiting at the end of its own", () => {
    const rows = rowsOf(m, [
      ["plan", ["a"]],
      ["threads", ["b"]],
      ["unfiled", ["c", "d"]],
    ]);
    expect(rows.map((r) => [r.key, r.section])).toEqual([
      ["/a", "plan"],
      ["/b", "threads"],
      ["/c", "unfiled"],
      ["/d", "unfiled"],
    ]);
    const { before, after } = buildRootLayout(rows, { threads: 2, unfiled: 1 });
    expect([...before]).toEqual([
      [0, [{ key: "heading:plan", heading: "plan" }]],
      [1, [{ key: "heading:threads", heading: "threads" }]],
      [
        2,
        [
          { key: "waiting:threads", waiting: 2 },
          { key: "heading:unfiled", heading: "unfiled" },
        ],
      ],
    ]);
    expect(after).toEqual([{ key: "waiting:unfiled", waiting: 1 }]);
  });

  it("still shows a section whose entries are all waiting", () => {
    const { before, after } = buildRootLayout(rowsOf(m, [["unfiled", ["c"]]]), { threads: 3 });
    expect(before.get(0)?.map((x) => x.key)).toEqual(["heading:threads", "waiting:threads", "heading:unfiled"]);
    expect(after).toEqual([]);
    expect(buildRootLayout([], { unfiled: 1 }).after.map((x) => x.key)).toEqual(["heading:unfiled", "waiting:unfiled"]);
  });

  it("arrives on the first row about the day, else the newest", () => {
    const planned: [Section, string[]][] = [
      ["suggested", ["a"]],
      ["unfiled", ["c"]],
    ];
    const unplanned: [Section, string[]][] = [
      ["threads", ["a"]],
      ["unfiled", ["c"]],
    ];
    expect(arrivalKey(rowsOf(m, planned))).toBe("/a");
    expect(arrivalKey(rowsOf(m, unplanned))).toBe("/c");
    expect(arrivalKey([])).toBeNull();
  });

  it("passes over Also (a record, not something to do), unless a day is only a record", () => {
    const also: [Section, string[]][] = [
      ["also", ["a"]],
      ["suggested", ["b"]],
      ["unfiled", ["c"]],
    ];
    expect(arrivalKey(rowsOf(m, also))).toBe("/b");
    expect(arrivalKey(rowsOf(m, [["also", ["a", "b"]]]))).toBe("/a");
  });

  it("puts day headings only among the entries in no thread", () => {
    const rows = rowsOf(m, [
      ["plan", ["a"]],
      ["unfiled", ["b", "c"]],
    ]);
    expect(rows.map((_, i) => rootDayBreak(rows, i))).toEqual([false, true, true]);
  });
});

describe("Times in the log", () => {
  it("shows one where a sitting starts: first, on a new day, or after 30 minutes", () => {
    const m = modelAt([
      ["a", at(9, 0)],
      ["b", at(9, 10)],
      ["c", at(9, 39)],
      ["d", at(10, 9)],
      ["e", at(9, 0, 1)],
    ]);
    const rows = rowsOf(m, [["unfiled", ["a", "b", "c", "d", "e"]]]);
    expect([...buildLayout([], rows).rowTime]).toEqual([0, 3, 4]);
  });

  it("counts time in the thread as part of the sitting, and a visit that starts one says when", () => {
    const m = modelAt([
      ["x", at(10, 20)],
      ["y", at(11, 5)],
      ["z", at(15, 0)],
    ]);
    const visit = (start: string, end?: string): Visit => ({ thread: "t", start, end, how: end ? "leave" : undefined });
    const spans = [visit(at(9, 0), at(10, 0)), visit(at(11, 0), at(11, 10)), visit(at(13, 0))];
    const { before, rowTime } = buildLayout(spans, rowsOf(m, [["unfiled", ["x", "y", "z"]]]));
    // x is 20 minutes after the first visit ended; y is during the second; z, during the one
    // still going.
    expect([...rowTime]).toEqual([]);
    expect([0, 1, 2].map((i) => before.get(i)?.map((mk) => mk.time))).toEqual([[true], [true], [true]]);
  });

  it("leaves out thread rows: they sit where the thread was made", () => {
    const m = modelAt([
      ["t", at(9, 0)],
      ["a", at(9, 10)],
    ]);
    m.apply({ id: "E9", v: 1, at: at(9, 0), actor: "you", device: "test", type: "open", data: { entry: "t" } });
    const rows = rowsOf(m, [["unfiled", ["t", "a"]]]);
    expect(rows.map((r) => r.thread)).toEqual([true, false]);
    const { rowDay, rowTime } = buildLayout([], rows);
    expect([[...rowDay], [...rowTime]]).toEqual([[0], [1]]);
  });

  it("at Today, shows them only among the entries in no thread", () => {
    const m = modelAt([
      ["a", at(8, 0)],
      ["b", at(9, 0)],
      ["c", at(9, 20)],
      ["d", at(10, 0)],
    ]);
    const rows = rowsOf(m, [
      ["plan", ["a"]],
      ["unfiled", ["b", "c", "d"]],
    ]);
    expect(rows.map((_, i) => rootTimeBreak(rows, i))).toEqual([false, true, false, true]);
  });
});
