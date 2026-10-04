import { describe, expect, it } from "vitest";
import { cleanVia, commandWord, readCount, Tally } from "./usage";

const T = Date.parse("2026-10-05T14:03:20Z");

describe("usage counts", () => {
  it("count per minute, alike in every other field", () => {
    const t = new Tally();
    t.add({ f: "move.line", via: "j", in: "thread" }, T);
    t.add({ f: "move.line", via: "j", in: "thread" }, T + 30_000);
    t.add({ f: "move.line", via: "k", in: "thread" }, T);
    t.add({ f: "move.line", via: "j", in: "thread" }, T + 60_000);
    expect(t.drain()).toEqual([
      { m: "2026-10-05T14:03", f: "move.line", via: "j", in: "thread", n: 2 },
      { m: "2026-10-05T14:03", f: "move.line", via: "k", in: "thread", n: 1 },
      { m: "2026-10-05T14:04", f: "move.line", via: "j", in: "thread", n: 1 },
    ]);
    expect(t.drain()).toEqual([]);
  });

  it("take keys, aliases, shortcuts and one short word as how, never a phrase", () => {
    for (const via of ["j", "<C-d>", "<Space>", ":letgo", "⌥Space", "⌥⇧Tab", "⇧Esc", "⌘↵", "click", "↑", "é"])
      expect(cleanVia(via)).toBe(via);
    for (const via of ["fri waiting on Sam", "two words", "a,b", "averyveryverylongword", "<C-d", "", 3])
      expect(cleanVia(via)).toBeUndefined();
  });

  it("name an unknown command only when it's one short word", () => {
    expect(commandWord("sort")).toBe(":sort");
    expect(commandWord("defer fri")).toBeUndefined();
    expect(commandWord("w!")).toBeUndefined();
    expect(commandWord("abcdefghijklm")).toBeUndefined();
  });

  it("keep only what they should hold, whatever comes in", () => {
    const raw = {
      m: "2026-10-05T14:03",
      f: "plan.defer",
      n: 2,
      via: "fri waiting on Sam",
      in: "my private thread",
      row: "plan",
      by: "someone",
      text: "a secret entry",
      entry: "01JABCDEFGHJKMNPQRSTVWXYZ0",
    };
    expect(readCount(raw)).toEqual({ m: "2026-10-05T14:03", f: "plan.defer", row: "plan", n: 2 });
    expect(JSON.stringify(readCount(raw))).not.toMatch(/secret|Sam|private|01J/);
  });

  it("aren't counts without a known feature, a minute and a sensible number", () => {
    const ok = { m: "2026-10-05T14:03", f: "undo", n: 1 };
    expect(readCount(ok)).toEqual(ok);
    expect(readCount({ ...ok, f: "undo.everything" })).toBeUndefined();
    expect(readCount({ ...ok, m: "yesterday" })).toBeUndefined();
    for (const n of [0, -1, 1.5, "3", 1e9]) expect(readCount({ ...ok, n })).toBeUndefined();
    expect(readCount("undo")).toBeUndefined();
    expect(readCount(null)).toBeUndefined();
  });

  it("check counts made elsewhere again, and add them up", () => {
    const t = new Tally();
    t.add({ f: "undo", via: "u" }, T);
    t.take([{ m: "2026-10-05T14:03", f: "undo", via: "u", n: 4 }, { f: "undo", n: 1 }, "junk"]);
    t.take("not a list");
    expect(t.drain()).toEqual([{ m: "2026-10-05T14:03", f: "undo", via: "u", n: 5 }]);
  });
});
