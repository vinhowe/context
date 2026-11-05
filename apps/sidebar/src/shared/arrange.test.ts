import { describe, expect, it } from "vitest";
import { DIVISION } from "./arrange";
import { Model, type Draft } from "./model";
import { planFor } from "./plan";
import { inverseOf } from "./undo";

let n = 0;
function apply(m: Model, drafts: Draft[]): void {
  for (const d of drafts) {
    n++;
    m.apply({
      ...d,
      id: `e${String(n).padStart(4, "0")}`,
      v: 1,
      at: `2026-10-10T10:00:${String(n % 60).padStart(2, "0")}Z`,
      actor: "you",
      device: "phone",
    });
  }
}

const create = (entry: string): Draft => ({ type: "create", data: { entry, text: entry } });
const commit = (entry: string, day = "2026-10-10"): Draft => ({ type: "commit", data: { entry, day } });

describe("the day in order (arrange)", () => {
  it("a day's plan follows its latest arrange; what's planned since follows that, as planned", () => {
    const m = new Model();
    apply(m, [create("a"), create("b"), create("c"), create("d"), commit("a"), commit("b"), commit("c")]);
    expect(planFor(m, "2026-10-10").map((i) => i.entry)).toEqual(["a", "b", "c"]);
    apply(m, [{ type: "arrange", data: { day: "2026-10-10", order: ["c", "a", "b"] } }, commit("d")]);
    expect(planFor(m, "2026-10-10").map((i) => i.entry)).toEqual(["c", "a", "b", "d"]);
    apply(m, [{ type: "arrange", data: { day: "2026-10-10", order: ["b", "zzz", "d"] } }]);
    expect(planFor(m, "2026-10-10").map((i) => i.entry)).toEqual(["b", "d", "a", "c"]);
  });

  it("a commit keeps its part of the day; time for an app, from an earlier log, is never on it", () => {
    const m = new Model();
    apply(m, [
      create("a"),
      create("b"),
      { type: "commit", data: { entry: "a", day: "2026-10-10", limit: 15, part: "afternoon" } },
      { type: "commit", data: { entry: "b", day: "2026-10-10", limit: 15, app: "instagram" } },
    ]);
    expect(planFor(m, "2026-10-10")).toMatchObject([{ entry: "a", limit: 15, part: "afternoon" }]);
  });
});

describe("where the parts of the day start (divide)", () => {
  const said = (from: string, morning: string): Draft => ({
    type: "divide",
    data: { from, morning, afternoon: "12:00", evening: "17:00", end: "22:00" },
  });

  it("holds from the day it's said until another says otherwise; an earlier day keeps its own", () => {
    const m = new Model();
    expect(m.arrangement.divisionOn("2026-10-10")).toEqual(DIVISION);
    apply(m, [said("2026-10-10", "08:00"), said("2026-10-12", "06:30")]);
    expect(m.arrangement.divisionOn("2026-10-09").morning).toBe("07:00");
    expect(m.arrangement.divisionOn("2026-10-10").morning).toBe("08:00");
    expect(m.arrangement.divisionOn("2026-10-11").morning).toBe("08:00");
    expect(m.arrangement.divisionOn("2026-10-20").morning).toBe("06:30");
    // Said again for the 10th: the 10th and 11th change, the 12th on keeps its own.
    apply(m, [said("2026-10-10", "09:00")]);
    expect(m.arrangement.divisionOn("2026-10-11").morning).toBe("09:00");
    expect(m.arrangement.divisionOn("2026-10-12").morning).toBe("06:30");
  });

  it("undo puts back what was said for that day, or what held there", () => {
    const m = new Model();
    apply(m, [said("2026-10-10", "08:00")]);
    const change = [said("2026-10-11", "10:00")];
    const back = inverseOf(change, m);
    apply(m, change);
    apply(m, back ?? []);
    expect(m.arrangement.divisionOn("2026-10-11").morning).toBe("08:00");
  });
});
