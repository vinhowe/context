// The projection's tables (ops.ts) come out the same from LiveStore (the renderer's) as from
// node:sqlite (local.ts: the tests', the gateway's), row for row, for any history.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { makeAdapter } from "@livestore/adapter-node";
import { createStorePromise } from "@livestore/livestore";
import type { Draft, Ev, Stance } from "../model";
import { LocalProjection } from "./local";
import { TABLES } from "./ops";
import { events, schema } from "./schema";

const IDS = ["a", "b", "c", "t"];
const id = fc.constantFrom(...IDS);
const stance = fc.option(fc.constantFrom<Stance>(1, 2, 3, 4, 5), { nil: null });

const draft: fc.Arbitrary<Draft> = fc.oneof(
  fc.record({ type: fc.constant("create" as const), data: fc.record({ entry: id, text: fc.constantFrom("x", "y") }) }),
  fc.record({ type: fc.constant("edit" as const), data: fc.record({ entry: id, text: fc.constantFrom("e1", "e2") }) }),
  fc.record({
    type: fc.constant("title" as const),
    data: fc.record({ entry: id, title: fc.constantFrom<string | null>("Name", "  ", null) }),
  }),
  fc.record({
    type: fc.constant("file" as const),
    data: fc.record({ entry: id, thread: id, day: fc.constantFrom<string | undefined>(undefined, "2026-11-24") }),
  }),
  fc.record({ type: fc.constant("unfile" as const), data: fc.record({ entry: id, thread: id }) }),
  fc.record({ type: fc.constant("open" as const), data: fc.record({ entry: id }) }),
  fc.record({
    type: fc.constant("resolve" as const),
    data: fc.record({ entry: id, outcome: fc.constantFrom("done" as const, "let_go" as const) }),
  }),
  fc.record({ type: fc.constant("cross" as const), data: fc.record({ entry: id, on: fc.boolean() }) }),
  fc.record({ type: fc.constant("delete" as const), data: fc.record({ entry: id }) }),
  fc.record({ type: fc.constant("restore" as const), data: fc.record({ entry: id }) }),
  fc.record({ type: fc.constant("feel" as const), data: fc.record({ entry: id, stance }) }),
  fc.record({
    type: fc.constant("predict" as const),
    data: fc.record({ entry: id, words: fc.constantFrom("", "it'll be fine") }),
  }),
  fc.record({ type: fc.constant("todo" as const), data: fc.record({ entry: id, on: fc.boolean() }) }),
  fc.record({
    type: fc.constant("task" as const),
    data: fc.record({ color: fc.nat(11), from: fc.option(id, { nil: null }), name: fc.option(id, { nil: undefined }) }),
  }),
  fc.record({ type: fc.constant("back" as const), data: fc.constant({}) }),
  fc.record({ type: fc.constant("name" as const), data: fc.record({ task: fc.constant("F0"), entry: id }) }),
  fc.record({
    type: fc.constant("commit" as const),
    data: fc.record({
      entry: id,
      day: fc.constantFrom("2026-11-23", "2026-11-24"),
      limit: fc.constantFrom<number | undefined>(30, undefined),
      aim: fc.constantFrom<string | undefined>("a", undefined),
    }),
  }),
  fc.record({
    type: fc.constant("decline" as const),
    data: fc.record({ entry: id, day: fc.constantFrom("2026-11-23", "2026-11-24") }),
  }),
  fc.record({
    type: fc.constant("uncommit" as const),
    data: fc.record({ entry: id, day: fc.constantFrom("2026-11-23", "2026-11-24") }),
  }),
  fc.record({
    type: fc.constant("mark" as const),
    data: fc.record({
      entry: id,
      day: fc.constantFrom("2026-11-23", "2026-11-24"),
      outcome: fc.constantFrom<"done" | "skipped" | null>("done", "skipped", null),
      at: fc.constantFrom<string | undefined>("10:00", undefined),
      early: fc.constantFrom<boolean | undefined>(true, false, undefined),
    }),
  }),
  fc.record({
    type: fc.constant("schedule" as const),
    data: fc.record({ entry: id, opens: fc.constantFrom<string | null>("2026-11-30", null) }),
  }),
  fc.record({
    type: fc.constant("report" as const),
    data: fc.record({
      entry: id,
      day: fc.constantFrom("2026-11-23", "2026-11-24"),
      words: fc.constantFrom("", "went fine"),
      matched: fc.constantFrom<"yes" | "no" | undefined>("yes", "no", undefined),
    }),
  }),
  fc.record({
    type: fc.constant("remind" as const),
    data: fc.record({ entry: id, at: fc.constantFrom<string | null>(null, "2026-11-24T20:00:00Z") }),
  }),
  fc.record({
    type: fc.constant("compare" as const),
    data: fc.record({
      thread: id,
      items: fc.constant(["a", "b"]).map((x) => [...x]),
      picks: fc.constant([0, 1]).map((x) => [...x]),
    }),
  }),
  fc.record({
    type: fc.constant("arrange" as const),
    data: fc.record({ day: fc.constant("2026-11-24"), order: fc.subarray(IDS) }),
  }),
  fc.record({
    type: fc.constant("divide" as const),
    data: fc.record({
      from: fc.constantFrom("2026-11-01", "2026-11-20"),
      morning: fc.constant("07:00"),
      afternoon: fc.constant("12:00"),
      evening: fc.constant("17:00"),
      end: fc.constantFrom("22:00", "23:00"),
    }),
  }),
  fc.record({
    type: fc.constant("buffer" as const),
    data: fc.record({
      thread: fc.option(id, { nil: null }),
      span: fc.constantFrom("day" as const, "week" as const),
      of: fc.constantFrom("2026-11-24", "2026-11-22"),
    }),
  }),
  fc.record({
    type: fc.constant("pin" as const),
    data: fc.record({
      entry: id,
      thread: fc.option(id, { nil: null }),
      until: fc.constantFrom<string | null>(null, "2026-12-01"),
    }),
  }),
  fc.record({
    type: fc.constant("unpin" as const),
    data: fc.record({ entry: id, thread: fc.option(id, { nil: null }) }),
  }),
  fc.record({ type: fc.constant("private" as const), data: fc.record({ thread: id, on: fc.boolean() }) }),
  fc.record({ type: fc.constant("order" as const), data: fc.record({ thread: id, order: fc.subarray(IDS) }) }),
  fc.record({
    type: fc.constant("due" as const),
    data: fc.record({
      entry: id,
      day: fc.constantFrom<string | null | undefined>("2026-11-30", null, undefined),
      lead: fc.constantFrom<number | undefined>(2, undefined),
    }),
  }),
);

const stamp = (drafts: Draft[]): Ev[] =>
  drafts.map((d, i) => {
    const data = Object.fromEntries(Object.entries(d.data).filter(([, v]) => v !== undefined));
    return {
      id: `F${String(i)}`,
      at: `2026-11-24T10:00:${String(i).padStart(2, "0")}Z`,
      actor: "you",
      device: "mac",
      ...d,
      data,
    } as Ev;
  });

const rows = (got: unknown): unknown[] => (Array.isArray(got) ? got : []);
const dump = (q: (sql: string) => readonly unknown[]) =>
  Object.values(TABLES).map((t) => q(`select * from ${t.sqliteDef.name} order by rowid`));

/** Every table, as LiveStore keeps it. */
async function fromLiveStore(evs: Ev[]) {
  const store = await createStorePromise({
    adapter: makeAdapter({ storage: { type: "in-memory" } }),
    schema,
    storeId: "projection",
    disableDevtools: true,
  });
  try {
    for (const { type, ...carried } of evs) store.commit(events[type](carried));
    return dump((query) => rows(store.query({ query, bindValues: {} })));
  } finally {
    await store.shutdownPromise();
  }
}

/** Every table, as node:sqlite keeps it. */
function fromNode(evs: Ev[]) {
  const p = new LocalProjection();
  for (const e of evs) p.put(e);
  return dump((sql) => p.rows(sql, {}).map((r: unknown) => ({ ...(r as object) })));
}

describe("the projection's tables", () => {
  it("are the same from LiveStore as from node:sqlite, row for row, for any history", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(draft, { maxLength: 30 }), async (drafts) => {
        const evs = stamp(drafts);
        expect(await fromLiveStore(evs)).toEqual(fromNode(evs));
      }),
      { numRuns: 60 },
    );
  }, 120_000);
});
