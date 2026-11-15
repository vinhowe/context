// The threads view's Recent and By area (recency.ts, areas.ts, today.ts's threadsTop), as cases
// the phone is held to (ThreadsViewCases in day-proto): the facts, the day and the time, and what
// each shows. Recorded here (UPDATE_CASES=1 writes threads.cases.json), since the sidebar's rules
// are the ones the phone follows; this test holds the sidebar to them too.
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Entry, Ev, Model } from "$shared/model";
import { Timeline } from "$shared/timeline";
import { areasIn, type Areas } from "./areas";
import { threadsTop } from "./today";

interface Out {
  activity: Record<string, string>;
  /** Until when each is held, by how often you came back to it (held.ts). */
  held: Record<string, string>;
  recent: string[];
  under: Record<string, string[]>;
  areas: string[];
  quiet: string[];
  areasOf: Record<string, string[]>;
  inside: Record<string, string[]>;
}

interface Case {
  name: string;
  today: string;
  now: string;
  facts: Ev[];
  out: Out;
}

const FILE = new URL("./threads.cases.json", import.meta.url);
const TODAY = "2026-10-10";
const NOW = "2026-10-10T18:00:00.000Z";
const DAY = 24 * 3600e3;

/** A moment `days` (and `hours`) before now. */
const ago = (days: number, hours = 0): string => new Date(Date.parse(NOW) - days * DAY - hours * 3600e3).toISOString();

let n = 0;
const fact = (type: string, at: string, data: Record<string, unknown>): Ev =>
  ({ id: `f${String(++n).padStart(4, "0")}`, type, v: 1, at, actor: "you", device: "cases", data }) as Ev;
const create = (entry: string, at: string): Ev => fact("create", at, { entry, text: entry });
const file = (entry: string, thread: string, at: string): Ev => fact("file", at, { entry, thread });
/** A thread made `days` ago, with something written in it then. */
const thread = (id: string, days: number): Ev[] => [
  create(id, ago(days)),
  create(`${id} note`, ago(days)),
  file(`${id} note`, id, ago(days)),
];

const ids = (es: readonly Entry[]): string[] => es.map((e) => e.id);

/** The view's Recent (and what's under each there) and By area (and its quiet areas). */
function sectionsOf(m: Model, areas: Areas): Pick<Out, "recent" | "under" | "areas" | "quiet"> {
  const [recent, byArea] = threadsTop(m, { day: TODAY, today: TODAY, now: Date.parse(NOW) }, areas).sections;
  const under = recent?.under ?? new Map<string, Entry[]>();
  return {
    recent: ids(recent?.entries ?? []),
    under: Object.fromEntries([...under].map(([k, v]) => [k, ids(v)])),
    areas: ids(byArea?.entries ?? []),
    quiet: ids(byArea?.quiet ?? []),
  };
}

function read(facts: Ev[]): Out {
  const t = new Timeline();
  t.add(facts);
  const areas = areasIn(t.model, TODAY);
  const live = [...areas.threads].sort((a, b) => (a.id < b.id ? -1 : 1));
  const of = (f: (id: string) => readonly string[]): Record<string, string[]> =>
    Object.fromEntries(live.map((e): [string, string[]] => [e.id, [...f(e.id)]]).filter(([, v]) => v.length > 0));
  return {
    activity: Object.fromEntries([...areas.activity].sort()),
    held: Object.fromEntries([...areas.held].sort()),
    ...sectionsOf(t.model, areas),
    areasOf: of((id) => areas.areasOf(id)),
    inside: of((id) => ids(areas.inside(id))),
  };
}

function scenarios(): Omit<Case, "out">[] {
  n = 0;
  const at = { today: TODAY, now: NOW };
  return [
    {
      name: "Recent: today's attention first, then the longest held; at least five, at most fifteen; By area quiets after 60 days",
      ...at,
      facts: [
        ...thread("A", 0.2),
        ...thread("B", 1),
        ...thread("C", 2),
        ...thread("D", 3),
        ...thread("E", 10),
        ...thread("F", 20),
        ...thread("G", 30),
        ...thread("H", 70),
      ],
    },
    {
      name: "Held: a one-off fades the next day; one written in on many days holds through a quiet spell; being in it holds it only that day",
      ...at,
      facts: [
        ...thread("Blog", 20),
        ...[18, 15, 12, 10, 8].flatMap((d) => [
          create(`blog ${String(d)}`, ago(d)),
          file(`blog ${String(d)}`, "Blog", ago(d)),
        ]),
        ...thread("Printer", 3),
        ...thread("Twitter", 30),
        ...[10, 6, 1].flatMap((d) => [
          fact("focus", ago(d), { thread: "Twitter" }),
          fact("unfocus", ago(d, -1), { thread: "Twitter", reason: "idle", since: ago(d, -1) }),
        ]),
        ...thread("Fresh", 0.1),
        ...["Old1", "Old2", "Old3"].flatMap((id) => thread(id, 40)),
      ],
    },
    {
      name: "Attention: a visit (ended, or still going), an edit, a plan made (or a day's thread put in) and its day come, a pin; finished, deleted and put off threads aside",
      ...at,
      facts: [
        ...["P", "Q", "R", "S", "U", "V", "W", "X", "Y"].flatMap((id) => thread(id, 30)),
        fact("focus", ago(5), { thread: "P" }),
        fact("unfocus", ago(4), { thread: "P", reason: "idle", since: ago(4, 1) }),
        fact("edit", ago(2), { entry: "Q note", text: "Q, again" }),
        fact("commit", ago(10), { entry: "R", day: "2026-10-07" }),
        // (Put in a day's thread, as a day's line is now: the same.)
        create("day", ago(9)),
        fact("buffer", ago(9), { thread: "day", span: "day", of: "2026-10-08" }),
        file("Y", "day", ago(9)),
        fact("pin", ago(1), { entry: "S note", thread: "S", until: null }),
        fact("focus", ago(0, 2), { thread: "U" }),
        fact("resolve", ago(1), { entry: "V", outcome: "done" }),
        fact("schedule", ago(1), { entry: "W", opens: "2026-10-12" }),
        fact("delete", ago(1), { entry: "X" }),
      ],
    },
    {
      name: "Recent's shape: one parent in Recent nests under it; two parents, or a loop, stay at the top",
      ...at,
      facts: [
        ...["Work", "Writing", "Jobs", "Blog", "Draft", "L1", "L2"].flatMap((id, i) => thread(id, 0.3 + i / 20)),
        file("Jobs", "Work", ago(0.2)),
        file("Blog", "Work", ago(0.2)),
        file("Blog", "Writing", ago(0.2)),
        file("Draft", "Blog", ago(0.2)),
        file("L1", "L2", ago(0.2)),
        file("L2", "L1", ago(0.2)),
      ],
    },
    {
      name: "By area: areas and what's inside them, a thread in two (a mirror), a loop nothing holds, and the quiet",
      ...at,
      facts: [
        ...["Home", "Kitchen", "Recipes", "Garden", "Outdoors", "La", "Lb"].flatMap((id, i) => thread(id, 2 + i)),
        ...thread("Old", 90),
        file("Kitchen", "Home", ago(1)),
        file("Recipes", "Kitchen", ago(1)),
        file("Garden", "Home", ago(1)),
        file("Garden", "Outdoors", ago(1)),
        file("La", "Lb", ago(4)),
        file("Lb", "La", ago(4)),
      ],
    },
    {
      name: "Buffers: the day's, week's and month's threads are in neither, though what's in them is filed there too",
      ...at,
      facts: [
        ...thread("Blog", 1),
        ...[
          ["Week", "week", "2026-10-04"],
          ["Month", "month", "2026-10"],
          ["Day", "day", TODAY],
        ].flatMap(([id = "", span, of]) => [
          create(id, ago(0.2)),
          fact("buffer", ago(0.2), { thread: id, span, of }),
          create(`${id} line`, ago(0.2)),
          file(`${id} line`, id, ago(0.2)),
        ]),
        file("Blog note", "Week", ago(0.1)),
        file("Blog", "Month", ago(0.1)),
      ],
    },
  ];
}

describe("the threads view, as the phone shows it too", () => {
  const made = scenarios().map((c) => ({ ...c, out: read(c.facts) }));
  if (process.env.UPDATE_CASES === "1") writeFileSync(FILE, `${JSON.stringify(made, null, 2)}\n`);
  const kept = JSON.parse(readFileSync(FILE, "utf8")) as Case[];

  it("has every case", () => {
    expect(kept.map((c) => c.name)).toEqual(made.map((c) => c.name));
  });
  it.each(kept.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    expect(read(c.facts)).toEqual(c.out);
  });
});
