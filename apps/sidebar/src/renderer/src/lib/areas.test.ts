import { describe, expect, it } from "vitest";
import { newId } from "$shared/ids";
import { Model, type Draft, type Entry } from "$shared/model";
import { areasIn } from "./areas";
import { buildRows, isRow, type Line } from "./outline";
import { heldOf, holdOf } from "./held";
import { activityOf, RECENT_MAX, RECENT_MIN, recentOf } from "./recency";
import { threadsTop, type DayAt } from "./today";

const SAT = "2026-10-03";
const NOW = new Date(2026, 9, 3, 12, 0).getTime();
let clock = 0;
/** The clock, `days` days before Saturday noon. */
const daysAgo = (days: number) => (clock = NOW - days * 24 * 60 * 60_000);
function apply(m: Model, ...drafts: Draft[]): void {
  for (const d of drafts) {
    clock += 1000;
    m.apply({ id: newId(clock), v: 1, at: new Date(clock).toISOString(), actor: "you", device: "test", ...d });
  }
}
const create = (entry: string): Draft => ({ type: "create", data: { entry, text: entry } });
const file = (entry: string, thread: string): Draft => ({ type: "file", data: { entry, thread } });
const open = (entry: string): Draft => ({ type: "open", data: { entry } });
const focus = (thread: string): Draft => ({ type: "focus", data: { thread } });
/** Threads (opened, so they're threads with nothing in them yet). */
const threads = (...ids: string[]): Draft[] => ids.flatMap((id) => [create(id), open(id)]);
const idsOf = (es: readonly Entry[]) => es.map((e) => e.id);
const at: DayAt = { day: SAT, today: SAT, now: NOW };

describe("when a thread last had your attention", () => {
  it("counts focus (now, while you're in it), writing in it, its plans and its pins", () => {
    const m = new Model();
    daysAgo(30);
    apply(m, ...threads("focused", "written", "planned", "pinned", "now", "done"));
    apply(m, create("note"), file("note", "written"), create("held"), file("held", "pinned"));
    daysAgo(3);
    apply(m, focus("focused"), { type: "unfocus", data: { thread: "focused" } });
    daysAgo(2);
    apply(m, { type: "edit", data: { entry: "note", text: "note, edited" } });
    apply(m, { type: "pin", data: { entry: "held", thread: "pinned", until: null } });
    apply(m, { type: "resolve", data: { entry: "done", outcome: "done" } });
    daysAgo(20);
    apply(m, { type: "commit", data: { entry: "planned", day: "2026-10-01" } });
    daysAgo(0);
    apply(m, focus("now"));
    const a = activityOf(m, SAT);
    const day = (iso: string | undefined) => iso?.slice(0, 10);
    expect(day(a.get("focused"))).toBe("2026-09-30");
    expect(day(a.get("written"))).toBe("2026-10-01");
    expect(a.get("planned")).toBe(new Date(2026, 9, 1, 4).toISOString()); // the day it was for
    expect(day(a.get("pinned"))).toBe("2026-10-01");
    expect(a.get("now")).toBe("~");
    expect(a.has("done")).toBe(false);
  });

  it("Recent: today's first, then what's still held, at least a few and at most a handful", () => {
    const m = new Model();
    const many = Array.from({ length: 20 }, (_, i) => `t${String(i).padStart(2, "0")}`);
    daysAgo(40);
    apply(m, ...threads(...many));
    const all = () => m.threads().slice();
    daysAgo(0.5);
    apply(m, create("n1"), file("n1", "t05"));
    daysAgo(0);
    apply(m, focus("t07"));
    const some = recentOf(all(), areasIn(m, SAT), NOW);
    expect(some.length).toBe(RECENT_MIN);
    expect(idsOf(some).slice(0, 2)).toEqual(["t07", "t05"]); // today's, then the one held
    apply(m, ...many.map(focus));
    expect(recentOf(all(), areasIn(m, SAT), NOW).length).toBe(RECENT_MAX);
  });
});

describe("how long a thread is held", () => {
  it("by the days you came back to it: a day for one, weeks for many", () => {
    expect([1, 2, 3, 8, 30].map(holdOf)).toEqual([1, 3, 5, 15, 21]);
  });

  it("a one-off fades the next day; one you keep coming back to holds through a quiet week", () => {
    const m = new Model();
    daysAgo(20);
    apply(m, ...threads("blog"));
    for (const d of [18, 15, 12, 10, 8]) {
      daysAgo(d);
      apply(m, create(`b${String(d)}`), file(`b${String(d)}`, "blog"));
    }
    daysAgo(3);
    apply(m, ...threads("printer"), create("p1"), file("p1", "printer"));
    const held = heldOf(m, SAT, ["blog", "printer"]);
    const iso = new Date(NOW).toISOString();
    expect((held.get("printer") ?? "") < iso).toBe(true);
    expect((held.get("blog") ?? "") > iso).toBe(true);
  });

  it("being in it doesn't hold it", () => {
    const m = new Model();
    daysAgo(30);
    apply(m, ...threads("x"));
    for (const d of [10, 6, 3]) {
      daysAgo(d);
      apply(m, focus("x"), { type: "unfocus", data: { thread: "x" } });
    }
    expect((heldOf(m, SAT, ["x"]).get("x") ?? "") < new Date(NOW).toISOString()).toBe(true);
  });
});

/** A and B are areas; X is in both; Y is in X; L1 and L2 hold each other and nothing holds them,
 *  L3 is in L1; F is finished, and G, in F only, is an area. */
function world(): Model {
  const m = new Model();
  daysAgo(10);
  apply(m, ...threads("A", "B", "X", "Y", "L1", "L2", "L3", "F", "G"));
  apply(m, file("X", "A"), file("X", "B"), file("Y", "X"), file("L1", "L2"), file("L2", "L1"), file("L3", "L1"));
  apply(m, file("G", "F"), { type: "resolve", data: { entry: "F", outcome: "done" } });
  apply(m, create("note"), file("note", "A"));
  daysAgo(1);
  apply(m, create("y1"), file("y1", "Y"));
  return m;
}

describe("areas", () => {
  it("are the threads in no other, and loops nothing else holds; a finished thread holds nothing", () => {
    const a = areasIn(world(), SAT);
    expect(idsOf(a.tops).sort()).toEqual(["A", "B", "G", "L1", "L2"]);
  });

  it("a thread sits inside every area it can be reached from (an area: only through a loop)", () => {
    const a = areasIn(world(), SAT);
    expect([...a.areasOf("Y")].sort()).toEqual(["A", "B"]);
    expect(a.areasOf("A")).toEqual([]);
    expect(a.areasOf("L1")).toEqual(["L2"]);
    expect([...a.areasOf("L3")].sort()).toEqual(["L1", "L2"]);
  });

  it("a thread's areas are named biggest first: the one with the most threads inside it", () => {
    const m = new Model();
    daysAgo(10);
    apply(m, ...threads("small", "big", "x", "y", "z"), file("x", "big"), file("y", "big"));
    apply(m, file("z", "small"), file("z", "big"));
    expect(areasIn(m, SAT).areasOf("z")).toEqual(["big", "small"]);
  });

  it("go newest first by what's inside them; folds hold threads only", () => {
    const a = areasIn(world(), SAT);
    expect(idsOf(a.tops).slice(0, 2).sort()).toEqual(["A", "B"]); // Y, inside both, was just focused
    expect(idsOf(a.inside("A"))).toEqual(["X"]);
    expect(a.within("A")).toBe(a.activity.get("Y"));
    expect(a.parents("X")).toEqual(["A", "B"]);
  });
});

describe("Today's threads", () => {
  const rowsOf = (m: Model, open: string[]): Line[] => {
    const top = threadsTop(m, at, areasIn(m, SAT));
    return buildRows(m, undefined, top.sections, open);
  };
  const said = (lines: Line[]) =>
    lines.map((l) => (isRow(l) ? `${l.key} ${l.section ?? ""}${l.mirror ? ` also ${l.mirror.join()}` : ""}` : l.key));

  it("Recent first, with the areas each is in, a thread under its one parent there; then every area, keyed apart", () => {
    const m = world();
    daysAgo(90);
    apply(m, ...threads("old1", "old2", "old3", "old4", "old5", "old6"));
    const rows = rowsOf(m, []).filter(isRow);
    const recent = rows.filter((r) => r.section === "recent");
    expect(recent.length).toBe(RECENT_MIN);
    // Y, the newest, is in X alone: X shows where Y would, with Y under it, named by X's areas.
    expect(recent[0]?.entry.id).toBe("X");
    expect([...(recent[0]?.inAreas ?? [])].sort()).toEqual(["A", "B"]);
    expect(recent[1]).toMatchObject({ key: "/X/Y", depth: 1, context: "X" });
    expect(recent[1]?.inAreas).toBeUndefined();
    const areas = rows.filter((r) => r.section === "areas");
    expect(areas.map((r) => r.entry.id).sort()).toEqual(["A", "B", "G", "L1", "L2"]);
    expect(recent.map((r) => r.key)).toContain("/L2");
    expect(areas.map((r) => r.key)).toContain("areas/L2");
    expect(rows.some((r) => r.inAreas && r.section === "areas")).toBe(false);
  });

  it("in Recent, opening a thread shows what's in it less the thread already shown under it", () => {
    const m = world();
    daysAgo(90);
    apply(m, ...threads("old1", "old2", "old3", "old4", "old5", "old6"));
    daysAgo(0);
    apply(m, create("in X"), file("in X", "X"));
    const recent = rowsOf(m, ["/X"])
      .filter(isRow)
      .filter((r) => r.section === "recent");
    expect(recent.filter((r) => r.entry.id === "Y").map((r) => r.key)).toEqual(["/X/Y"]);
    expect(recent.map((r) => r.key)).toContain("/X/in X");
  });

  it("an area's fold holds its threads, one in two places says where else; quiet areas sit behind a line", () => {
    const m = world();
    daysAgo(90);
    apply(m, ...threads("old1", "old2", "old3", "old4", "old5", "old6"));
    daysAgo(0);
    apply(m, ...["G", "L3", "L1", "L2", "Y"].map(focus));
    const lines = said(rowsOf(m, ["areas/A", "areas/B", "areas/quiet"]));
    expect(lines).toContain("areas/A/X areas also B");
    expect(lines).toContain("areas/B/X areas also A");
    expect(lines.slice(lines.indexOf("areas/quiet"))).toEqual([
      "areas/quiet",
      "areas/quiet/old6 areas",
      "areas/quiet/old5 areas",
      "areas/quiet/old4 areas",
      "areas/quiet/old3 areas",
      "areas/quiet/old2 areas",
      "areas/quiet/old1 areas",
    ]);
  });

  it("never opens a thread inside itself", () => {
    const m = world();
    const a = areasIn(m, SAT);
    const top = [{ section: "areas" as const, entries: [m.get("L1")].filter((e) => !!e), areas: a }];
    const lines = buildRows(m, undefined, top, ["areas/L1", "areas/L1/L2", "areas/L1/L2/L1"]).filter(isRow);
    expect(lines.map((r) => [r.key, r.expanded])).toEqual([
      ["areas/L1", true],
      ["areas/L1/L2", true],
      ["areas/L1/L2/L1", false],
      ["areas/L1/L3", false],
    ]);
  });
});
