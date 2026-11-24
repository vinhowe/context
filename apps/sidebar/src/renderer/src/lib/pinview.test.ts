import { describe, expect, it } from "vitest";
import { newId } from "$shared/ids";
import { type Model, type Draft, type Stance } from "$shared/model";
import { pinOf } from "$shared/pins";
import { pinCount, pinGroups, pinnedWords, pinOffer, stripPins, termOf } from "./pinview";
import { localModel } from "$shared/livestore/local";

const SAT = "2026-10-03";
let clock = Date.parse("2026-09-20T15:00:00Z");
function apply(m: Model, ...drafts: Draft[]): void {
  for (const d of drafts) {
    clock += 1000;
    m.apply({ id: newId(clock), at: new Date(clock).toISOString(), actor: "you", device: "test", ...d });
  }
}
const pin = (entry: string, thread: string | null, until: string | null): Draft => ({
  type: "pin",
  data: { entry, thread, until },
});
const filed = (entry: string, thread: string, stance?: Stance): Draft[] => [
  { type: "create", data: { entry, text: entry } },
  { type: "file", data: { entry, thread } },
  ...(stance ? [{ type: "feel", data: { entry, stance } } satisfies Draft] : []),
];

/** In thread T: a at 5 and b at 3 (held), c with no stance and d at 5 (both due). In F, which is
 *  finished: e. */
function pinned(): Model {
  const m = localModel();
  apply(m, { type: "create", data: { entry: "T", text: "T" } }, { type: "create", data: { entry: "F", text: "F" } });
  apply(m, ...filed("a", "T", 5), ...filed("b", "T", 3), ...filed("c", "T"), ...filed("d", "T", 5), ...filed("e", "F"));
  apply(m, pin("a", "T", "2026-10-10"), pin("b", "T", null), pin("d", "T", "2026-10-02"), pin("c", "T", "2026-10-01"));
  apply(m, pin("e", "F", "2026-10-01"), { type: "resolve", data: { entry: "F", outcome: "done" } });
  return m;
}

describe("the pins view", () => {
  it("is grouped: due (longest due first), then by stance in the thread, 5 to 1, none, then finished threads", () => {
    const m = pinned();
    const groups = pinGroups(m, SAT);
    expect(groups.filter((g) => g.entries.length).map((g) => [g.section, g.entries.map((e) => e.id)])).toEqual([
      ["due", ["c", "d"]],
      ["stance5", ["a"]],
      ["stance3", ["b"]],
      ["finished", ["e"]],
    ]);
    expect(pinCount(groups)).toBe("5 pins, 2 due");
    expect(pinCount(pinGroups(localModel(), SAT))).toBe("");
  });

  it("puts overall pins (a loose entry, or a whole thread) after the due ones", () => {
    const m = pinned();
    apply(m, { type: "create", data: { entry: "loose", text: "loose" } });
    apply(m, pin("loose", null, "2026-10-10"), pin("T", null, null), pin("a", null, "2026-10-01"));
    const groups = pinGroups(m, SAT).filter((g) => g.entries.length);
    expect(groups.slice(0, 2).map((g) => [g.section, g.entries.map((e) => e.id), g.threads])).toEqual([
      ["due", ["c", "a", "d"], ["T", null, "T"]],
      ["overall", ["T", "loose"], [null, null]],
    ]);
  });

  it("says each pin's term: due (amber while it asks), until a day, or always", () => {
    const m = pinned();
    const term = (entry: string, thread = "T") => termOf(m, pinOf(m, entry, thread)!, SAT);
    expect([term("c"), term("a"), term("b"), term("e", "F")]).toEqual([
      { text: "due Thu", warn: true },
      { text: "until Oct 10" },
      { text: "always" },
      { text: "due Thu", warn: false },
    ]);
  });
});

describe("the pinned strip", () => {
  it("holds a thread's pins (at Today, the overall ones), due first, then newest", () => {
    const m = pinned();
    apply(m, { type: "create", data: { entry: "loose", text: "loose" } }, pin("loose", null, null));
    expect(stripPins(m, "T", SAT).map((p) => p.entry)).toEqual(["c", "d", "b", "a"]);
    expect(stripPins(m, null, SAT).map((p) => p.entry)).toEqual(["loose"]);
    expect(stripPins(m, "F", SAT).map((p) => p.entry)).toEqual(["e"]);
  });
});

describe("pins in words", () => {
  it("offers pinning overall when there's no thread to write into", () => {
    expect(pinOffer("1w", "2026-10-10", SAT, true)).toBe("Pin overall for 1w");
    expect(pinOffer("always", null, SAT, true)).toBe("Pin overall, always");
  });

  it("for :pin's flash and the # picker's offer", () => {
    expect(pinnedWords("2026-10-10", false, SAT)).toBe("Pinned until Oct 10, u to undo");
    expect(pinnedWords("2026-10-10", true, SAT)).toBe("Pin renewed until Oct 10, u to undo");
    expect(pinnedWords(null, true, SAT)).toBe("Pinned, always, u to undo");
    expect(pinOffer("1w", "2026-10-10", SAT)).toBe("Pin here for 1w");
    expect(pinOffer("fri", "2026-10-09", SAT)).toBe("Pin here until Fri");
    expect(pinOffer("always", null, SAT)).toBe("Pin here, always");
  });
});
