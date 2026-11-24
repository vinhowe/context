// Comparing within a list (ranking.ts, docs/compare.md), as cases the phone and Context are held to
// (UPDATE_CASES=1 writes compare.cases.json): the facts, then each entry's score (rounded), the
// list by score, and the pair to ask next. And how fast the top comes right.
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Ev } from "./model";
import { nextPair, ranked } from "./ranking";
import { localModel } from "$shared/livestore/local";

interface Case {
  name: string;
  facts: Ev[];
  scores: Record<string, [number, number]>;
  ranked: string[];
  next: string[] | null;
}

const FILE = new URL("./compare.cases.json", import.meta.url);
let n = 0;
const fact = (type: string, data: Record<string, unknown>): Ev =>
  ({
    id: `c${String(++n).padStart(4, "0")}`,
    type,

    at: `2026-10-14T12:00:${String(n % 60).padStart(2, "0")}.000Z`,
    actor: "you",
    device: "cases",
    data,
  }) as Ev;
const list = (...items: string[]): Ev[] => [
  fact("create", { entry: "L", text: "reading" }),
  ...items.flatMap((e) => [fact("create", { entry: e, text: e }), fact("file", { entry: e, thread: "L" })]),
];
/** A sitting: each pair "a>b". */
const sitting = (...choices: string[]): Ev => {
  const items = [...new Set(choices.flatMap((c) => c.split(">")))];
  const picks = choices.flatMap((c) => c.split(">").map((x) => items.indexOf(x)));
  return fact("compare", { thread: "L", items, picks });
};
const round = (x: number): number => Math.round(x * 1e6) / 1e6;

const SAID: [string, Ev[]][] = [
  ["nothing compared: all alike; ask the first two", list("a", "b", "c")],
  ["one choice: a over b", [...list("a", "b", "c"), sitting("a>b")]],
  ["a over b, b over c, a over c: in that order", [...list("a", "b", "c"), sitting("a>b", "b>c"), sitting("a>c")]],
  ["a over b, then b over a: close again", [...list("a", "b"), sitting("a>b"), sitting("b>a")]],
  [
    "one filed in after: it's asked about first",
    [...list("a", "b", "c"), sitting("a>b", "b>c", "a>c"), ...list("d").slice(1)],
  ],
  [
    "crossed off: out of the list and the asking",
    [...list("a", "b", "c"), sitting("a>b", "b>c"), fact("cross", { entry: "a", on: true })],
  ],
  [
    "a pick that names nothing in items is passed over",
    [...list("a", "b"), fact("compare", { thread: "L", items: ["a", "b"], picks: [0, 1, 5, 0, 1] })],
  ],
  ["one in the list: nothing to ask", list("a")],
];

function outOf(name: string, facts: Ev[]): Case {
  const m = localModel();
  for (const f of facts) m.apply(f);
  const all = ranked(m, "L");
  const next = nextPair(m, "L");
  return {
    name,
    facts,
    scores: Object.fromEntries(all.map((r) => [r.entry.id, [round(r.score.mu), round(r.score.sigma)]])),
    ranked: all.map((r) => r.entry.id),
    next: next ? next.map((e) => e.id) : null,
  };
}

const cases = SAID.map(([name, facts]) => outOf(name, facts));

describe("comparing within a list: scores, order, what's asked", () => {
  if (process.env.UPDATE_CASES) writeFileSync(FILE, `${JSON.stringify(cases, null, 2)}\n`);
  const recorded = JSON.parse(readFileSync(FILE, "utf8")) as Case[];
  it.each(recorded.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    expect(outOf(c.name, c.facts)).toEqual(c);
  });
  it("the cases recorded are these", () => {
    expect(recorded.map((c) => c.name)).toEqual(cases.map((c) => c.name));
  });
});

describe("how fast the top comes right", () => {
  it("of twenty, the top three in order, answered truly, in under three choices each", () => {
    const ids = Array.from({ length: 20 }, (_, i) => `i${String(i).padStart(2, "0")}`);
    // The truth: a random order, fixed (a seeded shuffle).
    let seed = 7;
    const rand = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const truth = [...ids].sort(() => rand() - 0.5);
    const better = (a: string, b: string): boolean => truth.indexOf(a) < truth.indexOf(b);
    const m = localModel();
    for (const f of list(...ids)) m.apply(f);
    let asked = 0;
    let last: [string, string] | undefined;
    const topRight = (): boolean =>
      ranked(m, "L")
        .slice(0, 3)
        .map((r) => r.entry.id)
        .join() === truth.slice(0, 3).join();
    while (!topRight() && asked < 200) {
      const pair = nextPair(m, "L", { last });
      if (!pair) break;
      const [a, b] = pair.map((e) => e.id) as [string, string];
      m.apply(sitting(better(a, b) ? `${a}>${b}` : `${b}>${a}`));
      last = [a, b];
      asked++;
    }
    expect(topRight()).toBe(true);
    expect(asked).toBeLessThanOrEqual(60);
    console.log(`top three of twenty right after ${String(asked)} choices`);
  });
});

describe("a sitting still going, its choices not yet a fact", () => {
  /** Twelve choices among eight, answered by id, kept as the sitting (counted, or not): how many
   *  different pairs were asked. */
  const asked = (counted: boolean): number => {
    const ids = Array.from({ length: 8 }, (_, i) => `i${String(i)}`);
    const m = localModel();
    for (const f of list(...ids)) m.apply(f);
    const going = { items: ids, picks: [] as number[] };
    const seen = new Set<string>();
    let last: [string, string] | undefined;
    for (let i = 0; i < 12; i++) {
      const pair = nextPair(m, "L", { last, going: counted ? going : undefined });
      if (!pair) break;
      const [a, b] = pair.map((e) => e.id).sort() as [string, string];
      going.picks.push(ids.indexOf(a), ids.indexOf(b));
      seen.add(`${a}${b}`);
      last = [a, b];
    }
    return seen.size;
  };

  it("counts them in what it asks next, rather than the same two pairs by turns", () => {
    expect(asked(false)).toBe(2);
    expect(asked(true)).toBeGreaterThanOrEqual(8);
  });

  it("never asks a pair twice in it, until every pair has been", () => {
    const ids = ["a", "b", "c", "d", "e"];
    const m = localModel();
    for (const f of list(...ids)) m.apply(f);
    const going = { items: ids, picks: [] as number[] };
    const seen: string[] = [];
    for (let i = 0; i < 11; i++) {
      const [a, b] = (nextPair(m, "L", { going }) ?? []).map((e) => e.id).sort();
      if (a === undefined || b === undefined) break;
      seen.push(`${a}${b}`);
      going.picks.push(ids.indexOf(a), ids.indexOf(b));
    }
    expect(new Set(seen.slice(0, 10)).size).toBe(10);
    expect(seen).toHaveLength(11);
  });

  it("counts them in the order, and leaves the log's scores as they were", () => {
    const m = localModel();
    for (const f of list("a", "b")) m.apply(f);
    expect(ranked(m, "L", { going: { items: ["b", "a"], picks: [0, 1] } }).map((r) => r.entry.id)).toEqual(["b", "a"]);
    expect(ranked(m, "L").map((r) => r.entry.id)).toEqual(["a", "b"]);
  });
});

describe("a list of entries given, not just the thread's own", () => {
  it("compares those, scored as the thread's", () => {
    const m = localModel();
    for (const f of [
      ...list("a", "S"),
      fact("create", { entry: "b", text: "b" }),
      fact("file", { entry: "b", thread: "S" }),
    ])
      m.apply(f);
    m.apply(sitting("b>a"));
    const among = ["a", "b", "S"].map((id) => m.entries.get(id)).filter((e) => e !== undefined);
    expect(ranked(m, "L").map((r) => r.entry.id)).toEqual(["a"]);
    expect(ranked(m, "L", { among }).map((r) => r.entry.id)).toEqual(["b", "a"]);
    expect(nextPair(m, "L", { among })?.map((e) => e.id)).toEqual(["b", "a"]);
  });
});

describe("pairs shown already, not answered", () => {
  it("asks others while there are others, then those again", () => {
    const m = localModel();
    for (const f of list("a", "b", "c")) m.apply(f);
    const shown: [string, string][] = [];
    for (let i = 0; i < 3; i++) {
      const [a, b] = (nextPair(m, "L", { shown }) ?? []).map((e) => e.id);
      if (a === undefined || b === undefined) break;
      shown.push([a, b]);
    }
    expect(new Set(shown.map((p) => [...p].sort().join(""))).size).toBe(3);
    expect(nextPair(m, "L", { shown })).toBeDefined();
  });

  it("keeps the latest two pairs' entries out of the next, while there are enough others", () => {
    const ids = ["a", "b", "c", "d", "e", "f", "g"];
    const m = localModel();
    for (const f of list(...ids)) m.apply(f);
    const shown: [string, string][] = [];
    for (let i = 0; i < 3; i++) {
      const [a, b] = (nextPair(m, "L", { shown }) ?? []).map((e) => e.id);
      if (a === undefined || b === undefined) break;
      shown.push([a, b]);
    }
    expect(new Set(shown.flat()).size).toBe(6);
  });
});

describe("a random pick", () => {
  it("is among the few that would teach most, and not always the same", () => {
    const ids = ["a", "b", "c", "d", "e", "f"];
    const m = localModel();
    for (const f of list(...ids)) m.apply(f);
    let seed = 3;
    const rand = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const picks = new Set<string>();
    for (let i = 0; i < 30; i++)
      picks.add(
        (nextPair(m, "L", { rand }) ?? [])
          .map((e) => e.id)
          .sort()
          .join(""),
      );
    expect(picks.size).toBeGreaterThan(1);
    expect(picks.size).toBeLessThanOrEqual(5);
  });
});
