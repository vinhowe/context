import { describe, expect, it } from "vitest";
import { newId } from "./ids";
import { Model, type Draft, type Ev } from "./model";
import { inverseOf } from "./undo";
import { fromYesterday } from "./yesterday";
import { isOn, moveDrafts } from "./spans";

let clock = Date.parse("2026-11-10T15:00:00Z");
const stamp = (d: Draft): Ev => {
  clock += 1000;
  return { id: newId(clock), v: 1, at: new Date(clock).toISOString(), actor: "you", device: "test", ...d };
};
const run = (m: Model, ...drafts: Draft[]): Model => {
  for (const d of drafts) m.apply(stamp(d));
  return m;
};
const DAY = "2026-11-10";
const NOW = new Date("2026-11-10T15:00:00Z");
const create = (entry: string): Draft => ({ type: "create", data: { entry, text: entry } });
const where = (m: Model, entry: string) => (["day", "week", "month"] as const).filter((s) => isOn(m, entry, s, DAY));
const move = (m: Model, entry: string, to: "day" | "week" | "month", from?: "day" | "week" | "month" | "yesterday") =>
  moveDrafts(m, { entry, to, from }, { day: DAY, now: NOW });

describe("the day, the week and the month", () => {
  it("start empty: nothing is on them until it's put there", () => {
    const m = run(new Model(), create("a"));
    expect(where(m, "a")).toEqual([]);
    expect(m.weeks.aimsOf("2026-11")).toEqual([]);
  });

  it("a row moves from one to the next: off where it was, on where it goes", () => {
    const m = run(new Model(), create("a"));
    run(m, ...move(m, "a", "month"));
    expect(where(m, "a")).toEqual(["month"]);
    run(m, ...move(m, "a", "week", "month"));
    expect(where(m, "a")).toEqual(["week"]);
    run(m, ...move(m, "a", "day", "week"));
    expect(where(m, "a")).toEqual(["day"]);
    run(m, ...move(m, "a", "month", "day"));
    expect(where(m, "a")).toEqual(["month"]);
  });

  it("the month is the day's calendar month, the week its Sunday's", () => {
    const m = run(new Model(), create("a"));
    expect(move(m, "a", "month")).toEqual([{ type: "intend", data: { entry: "a", month: "2026-11" } }]);
    expect(move(m, "a", "week")).toEqual([{ type: "intend", data: { entry: "a", week: "2026-11-08" } }]);
  });

  it("moved to where it is, or onto where it already is, nothing changes", () => {
    const m = run(new Model(), create("a"), { type: "commit", data: { entry: "a", day: DAY } });
    expect(move(m, "a", "day", "day")).toEqual([]);
    expect(move(m, "a", "day")).toEqual([]);
  });

  it("from yesterday, moving it lets it go there, so it isn't offered as well", () => {
    const m = run(new Model(), create("a"), { type: "commit", data: { entry: "a", day: "2026-11-09" } });
    expect(fromYesterday(m, DAY).map((f) => f.entry)).toEqual(["a"]);
    run(m, ...move(m, "a", "week", "yesterday"));
    expect([where(m, "a"), fromYesterday(m, DAY)]).toEqual([["week"], []]);
  });

  it("one undo puts it back where it was", () => {
    const m = run(new Model(), create("a"), { type: "intend", data: { entry: "a", month: "2026-11", minutes: 60 } });
    const batch = move(m, "a", "day", "month");
    const back = inverseOf(batch, m) ?? [];
    run(m, ...batch, ...back);
    expect([where(m, "a"), m.weeks.aim("2026-11", "a")?.minutes]).toEqual([["month"], 60]);
  });
});
