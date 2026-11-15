// Day threads (daythreads.ts, docs/day-threads.md), as cases the phone is held to (DayThreadCases in
// day-proto): the facts, the day, and each day's lines (in order, done that day or not), the days an
// entry is on, the day a challenge's answer is for, and what an older build's commits file. Recorded
// here (UPDATE_CASES=1 writes daythreads.cases.json); this test holds them to the cases too.
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  answerDay,
  answerDrafts,
  daysOf,
  doneDrafts,
  doneOn,
  filingCommits,
  linesOn,
  offDay,
  onDay,
} from "./daythreads";
import { Model, type Draft, type Ev } from "./model";
import { inverseOf } from "./undo";

const TODAY = "2026-11-18";
const DAYS = ["2026-11-16", "2026-11-17", TODAY, "2026-11-19"];

interface Case {
  name: string;
  today: string;
  facts: Ev[];
  /** Each day with lines: [entry, done that day]. */
  lines: Record<string, [string, boolean][]>;
  /** Each entry on a day: the days. */
  days: Record<string, string[]>;
  /** For each entry with a prediction: the day its answer is for. */
  answerDay: Record<string, string>;
  /** What filing an older build's commits writes: [entry, the day whose thread it's filed in]. */
  filed: [string, string][];
  /** Where a line put on today goes: the thread (none: one would be made). */
  putsOn: string | null;
}

let n = 0;
const fact = (type: string, data: Record<string, unknown>): Ev =>
  ({
    id: `t${String(++n).padStart(4, "0")}`,
    type,
    v: 1,
    at: `2026-11-17T12:00:${String(n % 60).padStart(2, "0")}.000Z`,
    actor: "you",
    device: "cases",
    data,
  }) as Ev;
const entry = (id: string): Ev => fact("create", { entry: id, text: id });
/** A day's thread, made (`id` names it, so two can be made for one day). */
const thread = (day: string, id = `day ${day}`): Ev[] => [
  fact("create", { entry: id, text: day }),
  fact("buffer", { thread: id, span: "day", of: day }),
];
const file = (e: string, day: string, id = `day ${day}`): Ev => fact("file", { entry: e, thread: id });
const done = (e: string, day: string, outcome: "done" | null = "done"): Ev => fact("mark", { entry: e, day, outcome });

const SAID: [string, Ev[]][] = [
  ["a line written in the day's thread: on the day", [...thread(TODAY), entry("a"), file("a", TODAY)]],
  [
    "in the thread's order",
    [
      ...thread(TODAY),
      entry("a"),
      entry("b"),
      file("a", TODAY),
      file("b", TODAY),
      fact("order", { thread: `day ${TODAY}`, order: ["b", "a"] }),
    ],
  ],
  [
    "marked done that day, with no commit: done there",
    [...thread(TODAY), entry("a"), file("a", TODAY), done("a", TODAY)],
  ],
  [
    "marked, then not: not done",
    [...thread(TODAY), entry("a"), file("a", TODAY), done("a", TODAY), done("a", TODAY, null)],
  ],
  [
    "unfiled: off the day",
    [...thread(TODAY), entry("a"), file("a", TODAY), fact("unfile", { entry: "a", thread: `day ${TODAY}` })],
  ],
  [
    "on two days, done on one: the other's still open",
    [
      ...thread(TODAY),
      ...thread("2026-11-19"),
      entry("a"),
      file("a", TODAY),
      file("a", "2026-11-19"),
      done("a", TODAY),
    ],
  ],
  [
    "two threads made for one day (two devices at once): both its lines, in the later's order",
    [
      ...thread(TODAY, "mac"),
      ...thread(TODAY, "phone"),
      entry("a"),
      entry("b"),
      file("a", TODAY, "mac"),
      file("b", TODAY, "phone"),
      fact("order", { thread: "phone", order: ["b", "a"] }),
    ],
  ],
  ["before the switch: a day's thread holds no lines", [...thread("2026-11-14"), entry("a"), file("a", "2026-11-14")]],
  [
    "an older build's commit, on or after the switch: filed into the day's thread once",
    [
      ...thread(TODAY),
      entry("a"),
      entry("b"),
      fact("commit", { entry: "a", day: TODAY }),
      fact("commit", { entry: "b", day: "2026-11-19" }),
    ],
  ],
  [
    "a habit's commit stands as it is: not a line, never filed",
    [entry("h"), fact("commit", { entry: "h", day: TODAY, habit: true }), done("h", TODAY)],
  ],
  ["a commit before the switch: left as it was", [entry("a"), fact("commit", { entry: "a", day: "2026-11-14" })]],
  [
    "a challenge's answer: for the latest day holding it not done (yesterday's, this morning)",
    [...thread("2026-11-17"), entry("c"), fact("predict", { entry: "c", words: "calmer" }), file("c", "2026-11-17")],
  ],
  [
    "a challenge done yesterday and on today: today's answer",
    [
      ...thread("2026-11-17"),
      ...thread(TODAY),
      entry("c"),
      fact("predict", { entry: "c", words: "calmer" }),
      file("c", "2026-11-17"),
      done("c", "2026-11-17"),
      file("c", TODAY),
    ],
  ],
  ["a challenge on no day: today's", [entry("c"), fact("predict", { entry: "c", words: "calmer" })]],
  [
    "an older build's commit, filed, then taken off (unfile and uncommit): stays off",
    [
      ...thread(TODAY),
      entry("a"),
      fact("commit", { entry: "a", day: TODAY }),
      file("a", TODAY),
      fact("unfile", { entry: "a", thread: `day ${TODAY}` }),
      fact("uncommit", { entry: "a", day: TODAY }),
    ],
  ],
  [
    "two threads for one day, the later's making undone (deleted): the earlier's lines stay, and new ones go there",
    [
      ...thread(TODAY, "mac"),
      entry("a"),
      file("a", TODAY, "mac"),
      ...thread(TODAY, "phone"),
      entry("b"),
      file("b", TODAY, "phone"),
      fact("unfile", { entry: "b", thread: "phone" }),
      fact("delete", { entry: "phone" }),
    ],
  ],
  [
    "marked done, taken off, put back: done again (a day's mark stands while it's on that day)",
    [
      ...thread(TODAY),
      entry("a"),
      file("a", TODAY),
      done("a", TODAY),
      fact("unfile", { entry: "a", thread: `day ${TODAY}` }),
      file("a", TODAY),
    ],
  ],
];

const ids = (facts: Ev[]): string[] => [...new Set(facts.flatMap((f) => ("entry" in f.data ? [f.data.entry] : [])))];

function outOf(name: string, facts: Ev[]): Case {
  const m = new Model();
  for (const f of facts) m.apply(f);
  const lines = Object.fromEntries(
    DAYS.flatMap((d) => {
      const ls = linesOn(m, d).map((e): [string, boolean] => [e.id, doneOn(m, e.id, d)]);
      return ls.length ? [[d, ls]] : [];
    }),
  );
  const days = Object.fromEntries(ids(facts).flatMap((e) => (daysOf(m, e).length ? [[e, daysOf(m, e).sort()]] : [])));
  const said = ids(facts).filter((e) => m.predictions.of(e));
  const answers = Object.fromEntries(said.map((e) => [e, answerDay(m, e, TODAY)]));
  const drafts = filingCommits(m);
  const made = new Map(
    drafts.flatMap((d): [string, string][] =>
      d.type === "buffer" && d.data.thread ? [[d.data.thread, d.data.of]] : [],
    ),
  );
  const filed = drafts.flatMap((d): [string, string][] =>
    d.type === "file" ? [[d.data.entry, m.buffers.dayOf(d.data.thread) ?? made.get(d.data.thread) ?? "?"]] : [],
  );
  const putsOn = onDay(m, "new line", TODAY).find((d) => d.type === "file");
  const target = putsOn?.type === "file" && m.get(putsOn.data.thread) ? putsOn.data.thread : null;
  return { name, today: TODAY, facts, lines, days, answerDay: answers, filed, putsOn: target };
}

const cases = SAID.map(([name, facts]) => outOf(name, facts));

describe("day threads: a day's lines, done on a day, and the switch", () => {
  if (process.env.UPDATE_CASES)
    writeFileSync(new URL("./daythreads.cases.json", import.meta.url), `${JSON.stringify(cases, null, 2)}\n`);
  const recorded = JSON.parse(readFileSync(new URL("./daythreads.cases.json", import.meta.url), "utf8")) as Case[];
  it.each(recorded.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    expect(outOf(c.name, c.facts)).toEqual(c);
  });
  it("the cases recorded are these", () => {
    expect(recorded.map((c) => c.name)).toEqual(cases.map((c) => c.name));
  });
});

let clock = Date.parse("2026-11-18T15:00:00Z");
function apply(m: Model, ...drafts: Draft[]): Model {
  for (const d of drafts)
    m.apply({
      id: `x${String((clock += 1000))}`,
      v: 1,
      at: new Date(clock).toISOString(),
      actor: "you",
      device: "mac",
      ...d,
    });
  return m;
}

describe("putting on, taking off, done and answered", () => {
  const afternoon = new Date(2026, 10, 18, 14);
  it("puts it on: the day's thread made first, filed; a challenge asked about tonight; once", () => {
    const m = apply(
      new Model(),
      { type: "create", data: { entry: "c", text: "walk" } },
      { type: "predict", data: { entry: "c", words: "calmer" } },
    );
    const drafts = onDay(m, "c", TODAY, afternoon);
    expect(drafts.map((d) => d.type)).toEqual(["create", "buffer", "file", "remind"]);
    apply(m, ...drafts);
    expect([daysOf(m, "c"), onDay(m, "c", TODAY, afternoon)]).toEqual([[TODAY], []]);
    expect(offDay(m, "c", TODAY).map((d) => d.type)).toEqual(["unfile", "remind"]);
  });

  it("before the switch: putting on, taking off and done write nothing", () => {
    const m = apply(new Model(), { type: "create", data: { entry: "a", text: "a" } });
    const before = "2026-11-14";
    expect([onDay(m, "a", before), offDay(m, "a", before), doneDrafts(m, "a", before, true)]).toEqual([[], [], []]);
  });

  it("taking off a line an older build committed takes its commit off too", () => {
    const m = apply(
      new Model(),
      { type: "create", data: { entry: "a", text: "a" } },
      { type: "commit", data: { entry: "a", day: TODAY } },
    );
    apply(m, ...filingCommits(m));
    expect(offDay(m, "a", TODAY).map((d) => d.type)).toEqual(["unfile", "uncommit"]);
  });

  it("a mark undone puts back how it was: not done", () => {
    const m = apply(
      new Model(),
      { type: "create", data: { entry: "a", text: "a" } },
      ...onDay(new Model(), "a", TODAY),
    );
    const mark: Draft = { type: "mark", data: { entry: "a", day: TODAY, outcome: "done" } };
    const back = inverseOf([mark], m);
    apply(m, mark);
    expect(doneOn(m, "a", TODAY)).toBe(true);
    apply(m, ...(back ?? []));
    expect([back?.length, doneOn(m, "a", TODAY)]).toEqual([1, false]);
  });

  it("answered for a day whose thread doesn't hold it: filed there, done, the reminder answered", () => {
    const m = apply(
      new Model(),
      { type: "create", data: { entry: "c", text: "walk" } },
      { type: "predict", data: { entry: "c", words: "calmer" } },
      { type: "remind", data: { entry: "c", at: "2026-11-18T20:00:00.000Z" } },
    );
    const drafts = answerDrafts(m, { entry: "c", day: TODAY, words: "calm", matched: "yes" }, afternoon);
    expect(drafts.map((d) => d.type)).toEqual(["report", "create", "buffer", "file", "mark", "remind"]);
    apply(m, ...drafts);
    expect([daysOf(m, "c"), doneOn(m, "c", TODAY)]).toEqual([[TODAY], true]);
  });
});

describe("a challenge's reminder: the evening of the earliest day on or after today holding it, not done", () => {
  const afternoon = new Date(2026, 10, 18, 14);
  const evening = (day: number, hour = 20) => new Date(2026, 10, day, hour).toISOString();
  const challenge = (): Model =>
    apply(
      new Model(),
      { type: "create", data: { entry: "c", text: "walk" } },
      { type: "predict", data: { entry: "c", words: "calmer" } },
    );
  const reminds = (ds: Draft[]) => ds.flatMap((d) => (d.type === "remind" ? [d.data.at] : []));

  it("put on today: tonight; put on a later day: that day's evening; only a challenge", () => {
    expect(reminds(onDay(challenge(), "c", TODAY, afternoon))).toEqual([evening(18)]);
    expect(reminds(onDay(challenge(), "c", "2026-11-20", afternoon))).toEqual([evening(20)]);
    const plain = apply(new Model(), { type: "create", data: { entry: "a", text: "a" } });
    expect(reminds(onDay(plain, "a", TODAY, afternoon))).toEqual([]);
  });

  it("on Wednesday first, then on today: moved to tonight", () => {
    const m = challenge();
    apply(m, ...onDay(m, "c", "2026-11-20", afternoon));
    expect(reminds(onDay(m, "c", TODAY, afternoon))).toEqual([evening(18)]);
  });

  it("on today and tomorrow, answered tonight: tomorrow's evening, not none", () => {
    const m = challenge();
    apply(m, ...onDay(m, "c", TODAY, afternoon));
    apply(m, ...onDay(m, "c", "2026-11-19", afternoon));
    const answered = answerDrafts(m, { entry: "c", day: TODAY, words: "calm" }, afternoon);
    expect(reminds(answered)).toEqual([evening(19)]);
  });

  it("taken off today, still on tomorrow: tomorrow's evening; taken off its only day: none", () => {
    const m = challenge();
    apply(m, ...onDay(m, "c", TODAY, afternoon));
    apply(m, ...onDay(m, "c", "2026-11-19", afternoon));
    expect(reminds(offDay(m, "c", TODAY, afternoon))).toEqual([evening(19)]);
    const one = challenge();
    apply(one, ...onDay(one, "c", TODAY, afternoon));
    expect(reminds(offDay(one, "c", TODAY, afternoon))).toEqual([null]);
  });

  it("a reminder gone by lapsed with its day: put on today, asked about tonight", () => {
    const m = apply(challenge(), { type: "remind", data: { entry: "c", at: evening(17) } });
    expect(reminds(onDay(m, "c", TODAY, afternoon))).toEqual([evening(18)]);
  });

  it("anything asked about that isn't a challenge: answered, only: not filed, not done", () => {
    const m = apply(
      new Model(),
      { type: "create", data: { entry: "a", text: "how's the knee" } },
      { type: "remind", data: { entry: "a", at: evening(18) } },
    );
    const drafts = answerDrafts(m, { entry: "a", day: TODAY, words: "better" }, afternoon);
    expect(drafts.map((d) => [d.type, d.type === "remind" ? d.data.at : undefined])).toEqual([
      ["report", undefined],
      ["remind", null],
    ]);
  });
});
