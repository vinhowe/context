// Due (due.ts, docs/due.md), as cases the phone is held to (DueCases in day-proto): the facts, the
// day, what's asking (`asking`) and what no longer fits (`pastDue`). Recorded here
// (UPDATE_CASES=1 writes due.cases.json), since these rules are the ones the phone follows; this
// test holds them to the cases too.
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { asking, pastDue, type Asking } from "./due";
import { Model, type Ev } from "./model";

interface Case {
  name: string;
  today: string;
  facts: Ev[];
  asking: Asking[];
  /** Each due entry whose plan no longer fits, and its due day. */
  pastDue: Record<string, string>;
}

const FILE = new URL("./due.cases.json", import.meta.url);
const TODAY = "2026-10-14";

let n = 0;
const fact = (type: string, data: Record<string, unknown>, actor = "you"): Ev =>
  ({
    id: `d${String(++n).padStart(4, "0")}`,
    type,
    v: 1,
    at: `2026-10-13T12:00:${String(n % 60).padStart(2, "0")}.000Z`,
    actor,
    device: "cases",
    data,
  }) as Ev;
const entry = (id: string): Ev => fact("create", { entry: id, text: id });
const due = (id: string, day: string | null, lead?: number): Ev =>
  fact("due", { entry: id, day, ...(lead === undefined ? {} : { lead }) });
const canvasItem = (item: string, due: string, submitted = false): Ev =>
  fact(
    "canvas",
    { item, course: "452", courseName: "CS 401: Databases", title: item, due, url: "https://canvas", submitted },
    "canvas",
  );

const SAID: [string, Ev[]][] = [
  ["due in three days: asks from today (the lead it has unless said)", [entry("a"), due("a", "2026-10-17")]],
  ["due in four days: not yet", [entry("a"), due("a", "2026-10-18")]],
  ["a lead of a week: asks from a week before", [entry("a"), due("a", "2026-10-20", 7)]],
  ["a lead of none: asks on the day", [entry("a"), due("a", "2026-10-14", 0)]],
  ["past due and not done: still asks", [entry("a"), due("a", "2026-10-10")]],
  [
    "put off until a later day (>): that's its start",
    [entry("a"), due("a", "2026-10-16"), fact("schedule", { entry: "a", opens: "2026-10-15" })],
  ],
  [
    "put off until today: asks",
    [entry("a"), due("a", "2026-10-30"), fact("schedule", { entry: "a", opens: "2026-10-14" })],
  ],
  [
    "planned for today: not asking",
    [entry("a"), due("a", "2026-10-15"), fact("commit", { entry: "a", day: "2026-10-14" })],
  ],
  [
    "planned for a day after it's due: not asking, and no longer fits",
    [entry("a"), due("a", "2026-10-15"), fact("commit", { entry: "a", day: "2026-10-16" })],
  ],
  [
    "put off past its due day: no longer fits",
    [entry("a"), due("a", "2026-10-15"), fact("schedule", { entry: "a", opens: "2026-10-17" })],
  ],
  [
    "done on an earlier day: not asking",
    [
      entry("a"),
      due("a", "2026-10-15"),
      fact("commit", { entry: "a", day: "2026-10-12" }),
      fact("mark", { entry: "a", day: "2026-10-12", outcome: "done" }),
    ],
  ],
  ["finished: not asking", [entry("a"), due("a", "2026-10-15"), fact("resolve", { entry: "a", outcome: "done" })]],
  ["not due any more: not asking", [entry("a"), due("a", "2026-10-15"), due("a", null)]],
  [
    "not today (a decline): quiet today, asks tomorrow",
    [entry("a"), due("a", "2026-10-15"), fact("decline", { entry: "a", day: "2026-10-14" })],
  ],
  [
    "a declined yesterday: asks again today",
    [entry("a"), due("a", "2026-10-15"), fact("decline", { entry: "a", day: "2026-10-13" })],
  ],
  [
    "a Canvas item taken up: due when Canvas says, asking three days before",
    [
      entry("hw"),
      canvasItem("assignment-1", "2026-10-17T05:59:00.000Z"),
      fact("take", { item: "assignment-1", entry: "hw" }),
    ],
  ],
  [
    "a Canvas item with your own due day: yours stands",
    [
      entry("hw"),
      canvasItem("assignment-1", "2026-10-17T05:59:00.000Z"),
      fact("take", { item: "assignment-1", entry: "hw" }),
      due("hw", "2026-10-20"),
    ],
  ],
  [
    "a Canvas item submitted: not asking",
    [
      entry("hw"),
      canvasItem("assignment-1", "2026-10-15T05:59:00.000Z", true),
      fact("take", { item: "assignment-1", entry: "hw" }),
    ],
  ],
  ["a Canvas item not taken up: not an entry, so not asking", [canvasItem("assignment-1", "2026-10-15T05:59:00.000Z")]],
  [
    "a Canvas item with a lead of yours (no day): asks that long before Canvas's date",
    [
      entry("hw"),
      canvasItem("assignment-1", "2026-10-21T05:59:00.000Z"),
      fact("take", { item: "assignment-1", entry: "hw" }),
      fact("due", { entry: "hw", lead: 7 }),
    ],
  ],
  [
    "and when Canvas moves its date, the start moves with it",
    [
      entry("hw"),
      canvasItem("assignment-1", "2026-10-21T05:59:00.000Z"),
      fact("take", { item: "assignment-1", entry: "hw" }),
      fact("due", { entry: "hw", lead: 7 }),
      canvasItem("assignment-1", "2026-10-25T05:59:00.000Z"),
    ],
  ],
  ["several: soonest due first", [entry("b"), entry("a"), due("b", "2026-10-16"), due("a", "2026-10-15")]],
];

function outOf(name: string, facts: Ev[]): Case {
  const m = new Model();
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
