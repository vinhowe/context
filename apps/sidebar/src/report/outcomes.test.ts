import { describe, expect, it } from "vitest";
import type { Ev, EventData, EventType } from "../shared/model";
import { addDays, dayOf, dayStart } from "../shared/plan";
import { chancesByDay } from "./chances";
import { outcomesOf } from "./outcomes";
import { printEvents } from "./print";

let n = 0;
const ev = <K extends EventType>(type: K, data: EventData[K], at: string, device = "photon"): Ev =>
  ({ id: `E${String(++n).padStart(4, "0")}`, v: 1, at, actor: "you", device, type, data }) as Ev;

/** A moment `h` hours into a day (days start at 4am). */
const on = (day: string, h: number): string => new Date(dayStart(day).getTime() + h * 3_600_000).toISOString();

const D = "2026-09-10";
const T = on(D, 2);

describe("what the event log shows happened", () => {
  const evs = [
    ev("create", { entry: "t", text: "A thread" }, T),
    ev("open", { entry: "t" }, T),
    ev("focus", { thread: "t" }, T),
    ev("create", { entry: "e1", text: "written somewhere" }, on(D, 3)),
    ev("file", { entry: "e1", thread: "t", stance: 4 }, on(D, 3)),
    ev("create", { entry: "e2", text: "loose" }, on(D, 4)),
    ev("commit", { entry: "t", day: D }, on(D, 5)),
    ev("mark", { entry: "t", day: D, outcome: "done" }, on(D, 5)),
    ev("unfocus", { thread: "t", reason: "idle", since: on(D, 6) }, on(D, 7)),
    ev("delete", { entry: "e2" }, on(D, 8)),
    ev("restore", { entry: "e2" }, on(D, 8.01)),
    ev("resolve", { entry: "t", outcome: "let_go" }, on(D, 9)),
  ];
  const seen = outcomesOf(evs);
  const count = (k: string) => seen.get(k)?.n ?? 0;

  it("reads each change as the kind of thing it was", () => {
    expect(count("new threads")).toBe(1);
    expect(count("entries written")).toBe(2);
    expect(count("  with a stance")).toBe(1);
    expect(count("  in no thread")).toBe(1);
    expect(count("done without a plan (x on Also or Threads)")).toBe(1);
    expect(count("the away rule ended a visit")).toBe(1);
    expect(count("deleted")).toBe(1);
    expect(count("brought back (undo of a delete)")).toBe(1);
    expect(count("let go")).toBe(1);
    expect(seen.get("let go")?.last).toBe(D);
  });

  it("says what never happened, in counts and days only", () => {
    const text = printEvents({ events: evs.length, outcomes: seen, chances: chancesByDay(evs, D) }).join("\n");
    expect(text).toMatch(/new threads +1 on 1 day, last Sep 10/);
    expect(text).toMatch(/Never there: .*captures.*finished/);
    expect(text).not.toMatch(/A thread|written somewhere|loose/);
  });
});

describe("when there was a chance", () => {
  const before = addDays(D, -1);
  const evs = [
    ev("create", { entry: "t", text: "A thread" }, on(before, 1)),
    ev("open", { entry: "t" }, on(before, 1)),
    ev("commit", { entry: "t", day: before }, on(before, 1)),
    ev("create", { entry: "u", text: "Later" }, on(before, 2)),
    ev("schedule", { entry: "u", opens: addDays(D, 1) }, on(before, 2)),
  ];
  const chances = chancesByDay(evs, addDays(D, 1));

  it("finds what Today opened with, each day", () => {
    expect([...(chances.get(before) ?? [])]).toEqual(["plan"]);
    expect([...(chances.get(D) ?? [])]).toEqual([]); // (nothing is offered from yesterday any more)
    expect([...(chances.get(addDays(D, 1)) ?? [])].sort()).toEqual(["suggested"]);
  });

  it("starts at the first event's day", () => {
    expect([...chances.keys()][0]).toBe(dayOf(Date.parse(on(before, 1))));
  });
});
