import { describe, expect, it } from "vitest";
import { HistoryWalk, matches, otherSide, parseFilter, remember, stanceLine, type Filter } from "./filter";

const f = (line: string): Filter => {
  const r = parseFilter(line);
  if ("error" in r) throw new Error(r.error);
  return r;
};

describe("the / filter", () => {
  it("reads stance qualifiers the way the entry box writes stance", () => {
    expect(f("#2").stances).toEqual([2]);
    expect(f("#<3").stances).toEqual([1, 2]);
    expect(f("#>=4").stances).toEqual([4, 5]);
    expect(f("#1-2").stances).toEqual([1, 2]);
    expect(f("#<=2 #>=4").stances).toEqual([1, 2, 4, 5]);
    expect(f("framing").stances).toBeUndefined();
  });

  it("says when a # isn't a stance, and leaves other #words as words", () => {
    expect(parseFilter("#6")).toHaveProperty("error");
    expect(parseFilter("#<1")).toHaveProperty("error");
    expect(f("#zzzq").words).toEqual(["#zzzq"]);
  });

  it("matches words (all, case aside) and stance (entries without one never match a stance)", () => {
    expect(matches(f("Framing"), "framing: tools first", 4)).toBe(true);
    expect(matches(f("framing tools"), "framing: fit first", 4)).toBe(false);
    expect(matches(f("#>=4 framing"), "framing: tools first", 4)).toBe(true);
    expect(matches(f("#>=4"), "framing: tools first", 2)).toBe(false);
    expect(matches(f("#>=4"), "no stance", undefined)).toBe(false);
    expect(matches(f("tools"), "no stance, tools", undefined)).toBe(true);
  });
});

describe("the stance preview", () => {
  it("shows the other side: 1–2 see 4–5, 4–5 see 1–2, 3 sees both ends", () => {
    expect(stanceLine(otherSide(2))).toBe("#>=4");
    expect(stanceLine(otherSide(5))).toBe("#<=2");
    expect(stanceLine(otherSide(3))).toBe("#<=2 #>=4");
    expect(f(stanceLine(otherSide(3))).stances).toEqual(otherSide(3));
  });
});

describe("filter history", () => {
  it("keeps each filter once, newest last", () => {
    expect(remember(["#2", "framing"], "#2")).toEqual(["framing", "#2"]);
    expect(remember(["#2"], "  ")).toEqual(["#2"]);
    expect(remember(["a", "b", "c"], "d", 3)).toEqual(["b", "c", "d"]);
  });

  it("walks back through those starting with what was typed, and forward to it again", () => {
    const walk = new HistoryWalk(["#2", "framing", "#>=4", "#>=4 tools"], "#");
    expect([walk.older(), walk.older(), walk.older(), walk.older()]).toEqual(["#>=4 tools", "#>=4", "#2", undefined]);
    expect([walk.newer(), walk.newer(), walk.newer(), walk.newer()]).toEqual(["#>=4", "#>=4 tools", "#", undefined]);
  });

  it("from a line nobody typed (the thread's filter), walks every other one and back to it", () => {
    const walk = new HistoryWalk(["#2", "framing", "#>=4"], "", "#>=4");
    expect([walk.older(), walk.older(), walk.older()]).toEqual(["framing", "#2", undefined]);
    expect([walk.newer(), walk.newer(), walk.newer()]).toEqual(["framing", "#>=4", undefined]);
  });
});
