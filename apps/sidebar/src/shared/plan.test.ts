import { describe, expect, it } from "vitest";
import { Model, type Draft, type Ev } from "./model";
import { addDays, dayOf, planFor, suggestions, waitingUntil } from "./plan";
import { focusMinutes } from "./record";
import { inverseOf } from "./undo";
import { newId } from "./ids";
import { fromYesterday } from "./yesterday";

let clock = Date.parse("2026-10-03T09:00:00Z");
function stamp(d: Draft): Ev {
  clock += 1000;
  return { id: newId(clock), v: 1, at: new Date(clock).toISOString(), actor: "you", device: "test", ...d };
}
function run(...drafts: Draft[]): Model {
  const m = new Model();
  for (const d of drafts) m.apply(stamp(d));
  return m;
}
const create = (entry: string): Draft => ({ type: "create", data: { entry, text: entry } });
const commit = (entry: string, day: string, more: { limit?: number; at?: string } = {}): Draft => ({
  type: "commit",
  data: { entry, day, ...more },
});
const mark = (entry: string, day: string, outcome: "done" | "skipped" | null): Draft => ({
  type: "mark",
  data: { entry, day, outcome },
});
const schedule = (entry: string, opens: string | null): Draft => ({ type: "schedule", data: { entry, opens } });

const TODAY = "2026-10-03";
const YESTERDAY = "2026-10-02";

/** Where each entry shows in Today: one place at most. */
function today(m: Model, day = TODAY) {
  return {
    plan: planFor(m, day).map((i) => i.entry),
    yesterday: fromYesterday(m, day).map((c) => `${c.entry}@${c.day}`),
    suggested: suggestions(m, day).map((s) => s.entry),
  };
}

describe("days", () => {
  it("start at 4am local time", () => {
    expect(dayOf(new Date(2026, 9, 3, 3, 59))).toBe("2026-10-02");
    expect(dayOf(new Date(2026, 9, 3, 4, 0))).toBe("2026-10-03");
    expect(dayOf(new Date(2026, 9, 3, 23, 59))).toBe("2026-10-03");
  });

  it("add across month and year ends", () => {
    expect(addDays("2026-10-31", 1)).toBe("2026-11-01");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
});

describe("the plan", () => {
  it("keeps the order it was made in; committing again updates the details, not the place", () => {
    const m = run(create("a"), create("b"), commit("b", TODAY), commit("a", TODAY), commit("b", TODAY, { limit: 60 }));
    expect(planFor(m, TODAY).map((i) => [i.entry, i.limit])).toEqual([
      ["b", 60],
      ["a", undefined],
    ]);
  });

  it("a mark needs a commitment; uncommit takes it off, outcome and all", () => {
    const m = run(create("a"), mark("a", TODAY, "done"));
    expect(planFor(m, TODAY)).toEqual([]);
    m.apply(stamp(commit("a", TODAY)));
    m.apply(stamp(mark("a", TODAY, "done")));
    expect(planFor(m, TODAY)[0]?.outcome).toBe("done");
    m.apply(stamp({ type: "uncommit", data: { entry: "a", day: TODAY } }));
    m.apply(stamp(commit("a", TODAY)));
    expect(planFor(m, TODAY)[0]?.outcome).toBeUndefined();
  });

  it("ignores entries it doesn't know", () => {
    const m = run(commit("ghost", TODAY), schedule("ghost", TODAY));
    expect(today(m)).toEqual({ plan: [], yesterday: [], suggested: [] });
  });
});

describe("from yesterday", () => {
  it("offers only yesterday's open lines: nothing piles over from before", () => {
    const m = run(
      create("a"),
      create("b"),
      create("c"),
      create("old"),
      commit("a", addDays(TODAY, -3)),
      commit("b", YESTERDAY),
      commit("c", YESTERDAY),
      mark("c", YESTERDAY, "done"),
      commit("old", addDays(TODAY, -8)),
    );
    expect(today(m).yesterday).toEqual(["b@2026-10-02"]);
  });

  it("never offers a break from an earlier log: it was only asked for, that day", () => {
    const m = run(create("use-4"), {
      type: "commit",
      data: { entry: "use-4", day: YESTERDAY, limit: 15, app: "YouTube" },
    });
    expect(today(m).yesterday).toEqual([]);
  });

  it("only an entry's latest commitment counts: settling it settles the earlier ones", () => {
    const m = run(
      create("a"),
      commit("a", addDays(TODAY, -2)),
      commit("a", YESTERDAY),
      mark("a", YESTERDAY, "skipped"),
    );
    expect(today(m).yesterday).toEqual([]);
  });

  it("is settled by choosing it today, finishing it, or putting it off", () => {
    const m = run(create("a"), create("b"), create("c"), ...["a", "b", "c"].map((e) => commit(e, YESTERDAY)));
    m.apply(stamp(commit("a", TODAY)));
    m.apply(stamp({ type: "resolve", data: { entry: "b", outcome: "done" } }));
    m.apply(stamp(schedule("c", addDays(TODAY, 2))));
    expect(today(m)).toEqual({ plan: ["a"], yesterday: [], suggested: [] });
  });
});

describe("suggestions", () => {
  it("are what was put off until today or earlier", () => {
    const m = run(create("a"), create("b"), schedule("a", TODAY), schedule("b", addDays(TODAY, 1)));
    expect(today(m).suggested).toEqual(["a"]);
    expect(waitingUntil(m, "b", TODAY)).toBe("2026-10-04");
    expect(waitingUntil(m, "a", TODAY)).toBeUndefined();
  });

  it("go once chosen or declined for today, and come back tomorrow if declined", () => {
    const m = run(create("a"), create("b"), schedule("a", TODAY), schedule("b", TODAY));
    m.apply(stamp(commit("a", TODAY)));
    m.apply(stamp({ type: "decline", data: { entry: "b", day: TODAY } }));
    expect(today(m)).toEqual({ plan: ["a"], yesterday: [], suggested: [] });
    expect(today(m, addDays(TODAY, 1)).suggested).toEqual(["b"]);
  });

  it("a deferred commitment shows once: offered until it's deferred, suggested when it's due", () => {
    const m = run(create("a"), commit("a", YESTERDAY), schedule("a", addDays(TODAY, 1)));
    expect(today(m)).toEqual({ plan: [], yesterday: [], suggested: [] });
    expect(today(m, addDays(TODAY, 1))).toEqual({ plan: [], yesterday: [], suggested: ["a"] });
    // Chosen on the day it came due and left unsettled: offered the day after, not suggested.
    m.apply(stamp(commit("a", addDays(TODAY, 1))));
    expect(today(m, addDays(TODAY, 2))).toEqual({ plan: [], yesterday: ["a@2026-10-04"], suggested: [] });
  });
});

describe("focus minutes", () => {
  it("fill from visits to the thread, clipped to the day, an open one counting to now", () => {
    clock = new Date(2026, 9, 3, 3, 50).getTime(); // before the day starts
    const m = run(create("T"), create("U"), { type: "focus", data: { thread: "T" } });
    clock = new Date(2026, 9, 3, 4, 30).getTime();
    m.apply(stamp({ type: "focus", data: { thread: "U" } }));
    clock = new Date(2026, 9, 3, 5, 0).getTime();
    m.apply(stamp({ type: "focus", data: { thread: "T" } }));
    const now = new Date(2026, 9, 3, 5, 25, 30).getTime();
    expect(focusMinutes(m, "T", TODAY, now)).toBe(55); // 4:00–4:30, then 5:00–5:25
    expect(focusMinutes(m, "U", TODAY, now)).toBe(30);
  });
});

describe("undo", () => {
  it("puts a day's choice back as it was, outcome included", () => {
    const m = run(create("a"), commit("a", TODAY, { limit: 30 }), mark("a", TODAY, "done"));
    const batch: Draft[] = [{ type: "uncommit", data: { entry: "a", day: TODAY } }];
    const back = inverseOf(batch, m)!;
    for (const d of batch) m.apply(stamp(d));
    for (const d of back) m.apply(stamp(d));
    expect(planFor(m, TODAY).map(({ entry, limit, outcome }) => ({ entry, limit, outcome }))).toEqual([
      { entry: "a", limit: 30, outcome: "done" },
    ]);
  });

  it("logging something done (commit and mark at once) undoes to not planned", () => {
    const m = run(create("a"));
    const batch: Draft[] = [commit("a", TODAY), mark("a", TODAY, "done")];
    const back = inverseOf(batch, m)!;
    for (const d of [...batch, ...back]) m.apply(stamp(d));
    expect(m.plans.item(TODAY, "a")).toBeUndefined();
  });
});
