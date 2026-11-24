// Due (due.ts, docs/due.md), as cases the phone is held to (DueCases in day-proto): the facts, the
// day, what's asking (`asking`) and what no longer fits (`pastDue`). Recorded here
// (UPDATE_CASES=1 writes due.cases.json), since these rules are the ones the phone follows; this
// test holds them to the cases too.
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { asking, pastDue, type Asking } from "./due";
import type { Ev } from "./model";
import { localModel } from "$shared/livestore/local";

interface Case {
  name: string;
  today: string;
  facts: Ev[];
  asking: Asking[];
  /** Each due entry whose plan no longer fits, and its due day. */
  pastDue: Record<string, string>;
}

const FILE = new URL("./due.cases.json", import.meta.url);
const TODAY = "2026-11-18"; // (day threads from DAY_THREADS_FROM: daythreads.ts)

let n = 0;
const fact = (type: string, data: Record<string, unknown>): Ev =>
  ({
    id: `d${String(++n).padStart(4, "0")}`,
    type,

    at: `2026-11-17T12:00:${String(n % 60).padStart(2, "0")}.000Z`,
    actor: "you",
    device: "cases",
    data,
  }) as Ev;
const entry = (id: string): Ev => fact("create", { entry: id, text: id });
/** On that day: filed in its thread (made first), as daythreads.ts puts it. */
const onDay = (id: string, day: string): Ev[] => [
  fact("create", { entry: `day ${day}`, text: day }),
  fact("buffer", { thread: `day ${day}`, span: "day", of: day }),
  fact("file", { entry: id, thread: `day ${day}` }),
];
const due = (id: string, day: string | null, lead?: number): Ev =>
  fact("due", { entry: id, day, ...(lead === undefined ? {} : { lead }) });
const SAID: [string, Ev[]][] = [
  ["due in three days: asks from today (the lead it has unless said)", [entry("a"), due("a", "2026-11-21")]],
  ["due in four days: not yet", [entry("a"), due("a", "2026-11-22")]],
  ["a lead of a week: asks from a week before", [entry("a"), due("a", "2026-11-24", 7)]],
  ["a lead of none: asks on the day", [entry("a"), due("a", "2026-11-18", 0)]],
  ["past due and not done: still asks", [entry("a"), due("a", "2026-11-14")]],
  [
    "put off until a later day (>): that's its start",
    [entry("a"), due("a", "2026-11-20"), fact("schedule", { entry: "a", opens: "2026-11-19" })],
  ],
  [
    "put off until today: asks",
    [entry("a"), due("a", "2026-12-04"), fact("schedule", { entry: "a", opens: "2026-11-18" })],
  ],
  ["on today's thread: not asking", [entry("a"), due("a", "2026-11-19"), ...onDay("a", "2026-11-18")]],
  [
    "on a later day's thread than it's due: not asking, and no longer fits",
    [entry("a"), due("a", "2026-11-19"), ...onDay("a", "2026-11-20")],
  ],
  [
    "put off past its due day: no longer fits",
    [entry("a"), due("a", "2026-11-19"), fact("schedule", { entry: "a", opens: "2026-11-21" })],
  ],
  [
    "done on an earlier day: not asking",
    [
      entry("a"),
      due("a", "2026-11-19"),
      ...onDay("a", "2026-11-16"),
      fact("mark", { entry: "a", day: "2026-11-16", outcome: "done" }),
    ],
  ],
  [
    "done on today's thread, then taken off it: not done, so it asks again",
    [
      entry("a"),
      due("a", "2026-11-19"),
      ...onDay("a", "2026-11-18"),
      fact("mark", { entry: "a", day: "2026-11-18", outcome: "done" }),
      fact("unfile", { entry: "a", thread: "day 2026-11-18" }),
    ],
  ],
  ["finished: not asking", [entry("a"), due("a", "2026-11-19"), fact("resolve", { entry: "a", outcome: "done" })]],
  ["not due any more: not asking", [entry("a"), due("a", "2026-11-19"), due("a", null)]],
  [
    "not today (a decline): quiet today, asks tomorrow",
    [entry("a"), due("a", "2026-11-19"), fact("decline", { entry: "a", day: "2026-11-18" })],
  ],
  [
    "a declined yesterday: asks again today",
    [entry("a"), due("a", "2026-11-19"), fact("decline", { entry: "a", day: "2026-11-17" })],
  ],
  ["several: soonest due first", [entry("b"), entry("a"), due("b", "2026-11-20"), due("a", "2026-11-19")]],
];

function outOf(name: string, facts: Ev[]): Case {
  const m = localModel();
  for (const f of facts) m.apply(f);
  const late = [...new Set(facts.flatMap((f) => ("entry" in f.data ? [f.data.entry] : [])))].flatMap((e) => {
    const day = pastDue(m, e, TODAY);
    return day ? [[e, day] as const] : [];
  });
  return { name, today: TODAY, facts, asking: asking(m, TODAY), pastDue: Object.fromEntries(late) };
}

const cases = SAID.map(([name, facts]) => outOf(name, facts));

describe("due: what asks, and what no longer fits", () => {
  if (process.env.UPDATE_CASES) writeFileSync(FILE, `${JSON.stringify(cases, null, 2)}\n`);
  const recorded = JSON.parse(readFileSync(FILE, "utf8")) as Case[];
  it.each(recorded.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    expect(outOf(c.name, c.facts)).toEqual(c);
  });
  it("the cases recorded are these", () => {
    expect(recorded.map((c) => c.name)).toEqual(cases.map((c) => c.name));
  });
});
