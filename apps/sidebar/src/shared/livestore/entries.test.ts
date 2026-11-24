// The entries' tables (entries.ts) come out the same from LiveStore (the renderer's) as from
// node:sqlite (local.ts: the tests', the gateway's), for any history of the facts about entries.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { makeAdapter } from "@livestore/adapter-node";
import { createStorePromise } from "@livestore/livestore";
import { stanceOf, type Draft, type Ev, type Stance } from "../model";
import { events, schema } from "./schema";
import { modelOf } from "$shared/livestore/local";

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

const rows = (got: unknown): Record<string, unknown>[] =>
  Array.isArray(got) ? (got as Record<string, unknown>[]) : [];

/** What the tables say, in the Model's words. */
async function fromTables(evs: Ev[]) {
  const store = await createStorePromise({
    adapter: makeAdapter({ storage: { type: "in-memory" } }),
    schema,
    storeId: "entries",
    disableDevtools: true,
  });
  try {
    for (const { type, ...carried } of evs) store.commit(events[type](carried));
    const q = (sql: string) => rows(store.query({ query: sql, bindValues: {} }));
    const filed = q("select entry, thread, at, day from filings order by entry, thread");
    return q("select * from entries order by id").map((e) => ({
      id: e.id,
      text: e.text,
      title: e.title ?? undefined,
      attachments: JSON.parse(String(e.attachments)) as unknown,
      createdAt: e.createdAt,
      createdBy: e.createdBy,
      versions: e.versions,
      state: e.state,
      outcome: e.outcome ?? undefined,
      activeAt: e.activeAt,
      deleted: e.deleted === 1,
      crossed: e.crossed === 1,
      stance: e.readSaid === 1 ? ((e.read as Stance | null) ?? undefined) : ((e.felt as Stance | null) ?? undefined),
      filings: filed
        .filter((f) => f.entry === e.id)
        .map((f) => ({ thread: f.thread, at: f.at, ...(f.day ? { day: f.day } : {}) })),
    }));
  } finally {
    await store.shutdownPromise();
  }
}

/** What the Model says, over node:sqlite. */
function fromModel(evs: Ev[]) {
  return [...modelOf(evs).entries.values()]
    .sort((x, y) => (x.id < y.id ? -1 : 1))
    .map((e) => ({
      id: e.id,
      text: e.text,
      title: e.title,
      attachments: e.attachments,
      createdAt: e.createdAt,
      createdBy: e.createdBy,
      versions: e.versions,
      state: e.state,
      outcome: e.outcome,
      activeAt: e.activeAt,
      deleted: e.deleted === true,
      crossed: e.crossed === true,
      stance: stanceOf(e),
      filings: [...e.filings.values()]
        .sort((x, y) => (x.thread < y.thread ? -1 : 1))
        .map((f) => ({ thread: f.thread, at: f.at, ...(f.day ? { day: f.day } : {}) })),
    }));
}

describe("the entries' tables", () => {
  it("are the same from LiveStore as from node:sqlite, for any history", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(draft, { maxLength: 30 }), async (drafts) => {
        const evs = stamp(drafts);
        expect(await fromTables(evs)).toEqual(fromModel(evs));
      }),
      { numRuns: 60 },
    );
  }, 120_000);
});
