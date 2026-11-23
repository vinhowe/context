import { describe, expect, it } from "vitest";
import { withHeadings } from "./headings";
import { Model, type Entry, type Visit } from "$shared/model";
import {
  arrivalKey,
  buildLayout,
  buildRows,
  filingRows,
  isRow,
  nearestShown,
  rootDayBreak,
  rootTimeBreak,
  type Section,
  type TopSection,
} from "./outline";
import { buildRootLayout } from "./rootlayout";
import { closedUnder } from "./openfolds";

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
      ["today", ["a"]],
      ["recent", ["b"]],
      ["unfiled", ["c", "d"]],
    ]);
    expect(rows.map((r) => [r.key, r.section])).toEqual([
      ["today/a", "today"],
      ["/b", "recent"],
      ["/c", "unfiled"],
      ["/d", "unfiled"],
    ]);
    const waiting = { recent: 2, unfiled: 1 };
    const lines = withHeadings(rows, { folded: {}, kept: [], waiting });
    expect(lines.map((l) => l.key)).toEqual([
      "section:today",
      "today/a",
      "section:recent",
      "/b",
      "section:unfiled",
      "/c",
      "/d",
    ]);
    const { before, after } = buildRootLayout(lines, waiting);
    expect([...before]).toEqual([[4, [{ key: "waiting:recent", waiting: 2 }]]]);
    expect(after).toEqual([{ key: "waiting:unfiled", waiting: 1 }]);
  });

  it("still shows a section whose entries are all waiting", () => {
    const lines = withHeadings(rowsOf(m, [["unfiled", ["c"]]]), { folded: {}, kept: [], waiting: { recent: 3 } });
    expect(lines.map((l) => l.key)).toEqual(["section:recent", "section:unfiled", "/c"]);
    const { before, after } = buildRootLayout(lines, { recent: 3 });
    expect(before.get(1)?.map((x) => x.key)).toEqual(["waiting:recent"]);
    expect(after).toEqual([]);
    const alone = withHeadings([], { folded: {}, kept: [], waiting: { unfiled: 1 } });
    expect(alone.map((l) => l.key)).toEqual(["section:unfiled"]);
    expect(buildRootLayout(alone, { unfiled: 1 }).after.map((x) => x.key)).toEqual(["waiting:unfiled"]);
  });

  it("arrives on the newest row, unless the list is read from the top", () => {
    const unplanned: [Section, string[]][] = [
      ["recent", ["a"]],
      ["unfiled", ["c"]],
    ];
    expect(arrivalKey(rowsOf(m, unplanned))).toBe("/c");
    expect(arrivalKey(rowsOf(m, [["today", ["a", "b"]]]))).toBe("today/a");
    expect(arrivalKey([])).toBeNull();
  });

  it("puts day headings only among the entries in no thread", () => {
    const rows = rowsOf(m, [
      ["today", ["a"]],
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
    expect(rows.filter(isRow).map((r) => r.thread)).toEqual([true, false]);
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
      ["today", ["a"]],
      ["unfiled", ["b", "c", "d"]],
    ]);
    expect(rows.map((_, i) => rootTimeBreak(rows, i))).toEqual([false, true, false, true]);
  });
});

describe("A filtered thread", () => {
  // t holds a, s (a thread holding x, open in place) and b.
  const m = modelAt([
    ["t", at(9, 0)],
    ["a", at(9, 1)],
    ["s", at(9, 2)],
    ["x", at(9, 3)],
    ["b", at(9, 4)],
  ]);
  const filings: [string, string][] = [
    ["a", "t"],
    ["s", "t"],
    ["x", "s"],
    ["b", "t"],
  ];
  filings.forEach(([entry, thread], i) =>
    m.apply({
      id: `F${String(i)}`,
      v: 1,
      at: at(9, 5),
      actor: "you",
      device: "test",
      type: "file",
      data: { entry, thread },
    }),
  );
  const all = buildRows(m, m.get("t"), [], ["t/s"]);
  const keys = (rows: { key: string }[]): string[] => rows.map((r) => r.key);
  const own = (except?: string) =>
    m
      .members("t")
      .filter((e) => e.id !== except)
      .map((entry) => ({ entry, thread: "t" }));
  const without = (id: string) => filingRows(m, own(id), ["t/s"]);

  it("shows the filings it keeps, keyed as the thread's rows, with what's open beneath them", () => {
    expect(keys(all)).toEqual(["t/a", "t/s", "t/s/x", "t/b"]);
    expect(keys(filingRows(m, own(), ["t/s"]))).toEqual(keys(all));
    expect(keys(without("a"))).toEqual(["t/s", "t/s/x", "t/b"]);
    expect(keys(without("s"))).toEqual(["t/a", "t/b"]);
  });

  it("moves the selection off a hidden row to the nearest one shown: after it, else before", () => {
    expect(nearestShown(all, without("s"), "t/s/x")).toBe("t/b");
    expect(nearestShown(all, without("b"), "t/b")).toBe("t/s/x");
    expect(nearestShown(all, [], "t/b")).toBeNull();
    expect(nearestShown(all, without("s"), "t/gone")).toBeNull();
  });
});

describe("Pins in the outline", () => {
  const m = model("a", "b", "t", "u");
  const get = (id: string): Entry => m.get(id)!;
  /** A section of pins: [entry, the thread it's pinned in]. */
  const pinned = (section: Section, ...pins: [string, string][]): TopSection => ({
    section,
    entries: pins.map(([e]) => get(e)),
    threads: pins.map(([, t]) => t),
  });
  const loose: TopSection = { section: "unfiled", entries: [get("b")] };

  it("shows a pin as filed in its thread; in the pins view, its key says which thread", () => {
    const today = buildRows(m, undefined, [pinned("recent", ["a", "t"]), loose], []);
    expect(today.filter(isRow).map((r) => [r.key, r.context])).toEqual([
      ["/a", "t"],
      ["/b", null],
    ]);
    const all = buildRows(m, undefined, [pinned("due", ["a", "t"]), pinned("stance5", ["a", "u"])], []);
    expect(all.filter(isRow).map((r) => [r.key, r.context])).toEqual([
      ["t/a", "t"],
      ["u/a", "u"],
    ]);
    expect(withHeadings(all, { folded: {}, kept: [], waiting: {} }).map((l) => l.key)).toEqual([
      "section:due",
      "t/a",
      "section:stance5",
      "u/a",
    ]);
  });

  it("arrives in the pins view on its first row", () => {
    expect(
      arrivalKey(buildRows(m, undefined, [pinned("stance3", ["a", "t"]), pinned("nostance", ["b", "t"])], [])),
    ).toBe("t/a");
  });

  it("zM closes what's open under the rows on screen, and nothing else", () => {
    const rows = buildRows(m, undefined, [pinned("stance3", ["a", "t"])], []);
    expect(closedUnder(rows, ["t/a", "t/a/x", "/a", "u/a"])).toEqual(["/a", "u/a"]);
  });
});

describe("Folds", () => {
  it("open as an outliner's do: all a thread holds, in its order", () => {
    const ids = Array.from({ length: 13 }, (_, i) => `e${String(i).padStart(2, "0")}`);
    const m = modelAt([["T", at(8, 0)], ...ids.map((id, i): [string, string] => [id, at(9, i)])]);
    ids.forEach((entry, i) =>
      m.apply({
        id: `F${String(i)}`,
        v: 1,
        at: at(10, i),
        actor: "you",
        device: "test",
        type: "file",
        data: { entry, thread: "T" },
      }),
    );
    const T = m.get("T");
    if (!T) throw new Error("no T");
    const rows = buildRows(m, undefined, [{ section: "recent", entries: [T] }], ["/T"]);
    const [top, ...inside] = rows.filter(isRow);
    expect(top?.earlier).toBeUndefined();
    expect(inside.map((r) => r.entry.id)).toEqual(ids);
  });
});

describe("the thread on screen, as an outliner", () => {
  const m = modelAt([
    ["t", at(9, 0)],
    ["s", at(9, 1)],
    ["x", at(9, 2)],
  ]);
  const filings: [string, string][] = [
    ["s", "t"],
    ["x", "s"],
  ];
  filings.forEach(([entry, thread], i) =>
    m.apply({
      id: `O${String(i)}`,
      v: 1,
      at: at(9, 5),
      actor: "you",
      device: "test",
      type: "file",
      data: { entry, thread },
    }),
  );
  const keys = (open: Parameters<typeof buildRows>[3]): string[] =>
    buildRows(m, m.get("t"), [], open).map((r) => r.key);
  it("opens its threads by default, their children inline", () => {
    expect(keys([])).toEqual(["t/s", "t/s/x"]);
  });
  it("keeps one folded once you've folded it", () => {
    expect(keys({ expanded: [], shut: ["t/s"] })).toEqual(["t/s"]);
  });
});
