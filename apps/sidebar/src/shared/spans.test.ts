import { describe, expect, it } from "vitest";
import { newId } from "./ids";
import { type Model, type Draft, type Ev } from "./model";
import { inverseOf } from "./undo";
import { isOn, moveDrafts } from "./spans";
import { bufferOf, queueOf } from "./buffers";
import { localModel } from "$shared/livestore/local";

let clock = Date.parse("2026-11-18T15:00:00Z");
const stamp = (d: Draft): Ev => {
  clock += 1000;
  return { id: newId(clock), at: new Date(clock).toISOString(), actor: "you", device: "test", ...d };
};
const run = (m: Model, ...drafts: Draft[]): Model => {
  for (const d of drafts) m.apply(stamp(d));
  return m;
};
const DAY = "2026-11-18"; // (day threads from 2026-11-17: daythreads.ts)
const NOW = new Date("2026-11-18T15:00:00Z");
const create = (entry: string): Draft => ({ type: "create", data: { entry, text: entry } });
const where = (m: Model, entry: string) => (["day", "week", "month"] as const).filter((s) => isOn(m, entry, s, DAY));
const move = (m: Model, entry: string, to: "day" | "week" | "month", from?: "day" | "week" | "month") =>
  moveDrafts(m, { entry, to, from }, { day: DAY, now: NOW });

describe("the day, the week and the month", () => {
  it("start empty: nothing is on them until it's put there", () => {
    const m = run(localModel(), create("a"));
    expect(where(m, "a")).toEqual([]);
    expect([bufferOf(m, "week", DAY), bufferOf(m, "month", DAY)]).toEqual([undefined, undefined]);
  });

  it("a row moves from one to the next: off where it was, on where it goes", () => {
    const m = run(localModel(), create("a"));
    run(m, ...move(m, "a", "month"));
    expect(where(m, "a")).toEqual(["month"]);
    run(m, ...move(m, "a", "week", "month"));
    expect(where(m, "a")).toEqual(["week"]);
    run(m, ...move(m, "a", "day", "week"));
    expect(where(m, "a")).toEqual(["day"]);
    run(m, ...move(m, "a", "month", "day"));
    expect(where(m, "a")).toEqual(["month"]);
  });

  it("the first thing put on the week or the month makes its buffer: a thread, named for it", () => {
    const m = run(localModel(), create("a"), create("b"));
    run(m, ...move(m, "a", "month"), ...move(m, "b", "week"));
    expect([bufferOf(m, "month", DAY)?.text, bufferOf(m, "week", DAY)?.text]).toEqual([
      "November 2026",
      "Week of November 15, 2026",
    ]);
    run(m, ...move(m, "b", "month", "week"));
    expect(queueOf(m, "month", DAY).map((e) => e.id)).toEqual(["a", "b"]);
    expect(move(m, "a", "week")).toEqual([
      { type: "file", data: { entry: "a", thread: bufferOf(m, "week", DAY)?.id } },
    ]);
  });

  it("a thread's entry put on the week stays in its thread too", () => {
    const m = run(localModel(), create("t"), create("a"), { type: "file", data: { entry: "a", thread: "t" } });
    run(m, ...move(m, "a", "week"));
    expect([...(m.get("a")?.filings.keys() ?? [])]).toEqual(["t", bufferOf(m, "week", DAY)?.id]);
  });

  it("moved to where it is, or onto where it already is, nothing changes", () => {
    const m = run(localModel(), create("a"));
    run(m, ...move(m, "a", "day"));
    expect(move(m, "a", "day", "day")).toEqual([]);
    expect(move(m, "a", "day")).toEqual([]);
  });

  it("one undo puts it back where it was, and a buffer it made goes", () => {
    const m = run(localModel(), create("a"));
    run(m, ...move(m, "a", "day"));
    const batch = move(m, "a", "month", "day");
    const back = inverseOf(batch, m) ?? [];
    run(m, ...batch, ...back);
    expect([where(m, "a"), bufferOf(m, "month", DAY)]).toEqual([["day"], undefined]);
  });
});
