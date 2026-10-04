import { describe, expect, it } from "vitest";
import { HistoryWalk, matches, otherSide, parseFilter, remember, shapeOf, stanceLine, type Filter } from "./filter";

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
    expect(f("#zzzq").words.fuzzy).toEqual(["#zzzq"]);
  });

  const row = (text: string, stance?: 1 | 2 | 3 | 4 | 5, pinned = false) => ({
    text: text.toLowerCase(),
    stance,
    pinned,
  });

  it("matches words (all, case aside) and stance (entries without one never match a stance)", () => {
    expect(matches(f("Framing"), row("framing: tools first", 4))).toBe(true);
    expect(matches(f("framing tools"), row("framing: fit first", 4))).toBe(false);
    expect(matches(f("#>=4 framing"), row("framing: tools first", 4))).toBe(true);
    expect(matches(f("#>=4"), row("framing: tools first", 2))).toBe(false);
    expect(matches(f("#>=4"), row("no stance"))).toBe(false);
    expect(matches(f("tools"), row("no stance, tools"))).toBe(true);
  });

  it("reads #pin, and # terms mean any of them", () => {
    expect(f("#pin")).toMatchObject({ pin: true });
    expect(f("#1-5 #pin")).toMatchObject({ pin: true, stances: [1, 2, 3, 4, 5] });
    expect(matches(f("#pin"), row("held up", undefined, true))).toBe(true);
    expect(matches(f("#pin"), row("not held up", 5))).toBe(false);
    expect(matches(f("#1-5 #pin"), row("pinned, no stance", undefined, true))).toBe(true);
    expect(matches(f("#1-5 #pin"), row("a stance, not pinned", 3))).toBe(true);
    expect(matches(f("#1-5 #pin"), row("neither"))).toBe(false);
    expect(matches(f("#>=4 #pin framing"), row("framing", 2, true))).toBe(true);
    expect(matches(f("#>=4 #pin framing"), row("tools", 5, true))).toBe(false);
  });

  it("matches words fuzzily, and =word exactly", () => {
    expect(matches(f("framng"), row("framing: tools first"))).toBe(true);
    expect(matches(f("=framng"), row("framing: tools first"))).toBe(false);
    expect(matches(f("=Tools"), row("framing: tools first"))).toBe(true);
  });

  it("says what it's made of, never its words", () => {
    expect([f("a"), f("#2"), f("#pin"), f("#1-5 #pin"), f("#pin a")].map(shapeOf)).toEqual([
      "words",
      "stance",
      "pin",
      "relevant",
      "both",
    ]);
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
