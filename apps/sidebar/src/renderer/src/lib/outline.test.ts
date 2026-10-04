import { describe, expect, it } from "vitest";
import { Model, type Entry } from "$shared/model";
import { arrivalKey, buildRootLayout, buildRows, rootDayBreak, type Section } from "./outline";

/** Entries a, b, c…, written a day apart. */
function model(...ids: string[]): Model {
  const m = new Model();
  ids.forEach((entry, i) =>
    m.apply({
      id: `E${String(i)}`,
      v: 1,
      at: `2026-10-0${String(i + 1)}T15:00:00.000Z`,
      actor: "you",
      device: "test",
      type: "create",
      data: { entry, text: entry },
    }),
  );
  return m;
}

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
