// Stage 2 of the projection (docs/livestore.md): entries and their filings as tables, kept by
// materializers as plain SQL, a fact at a time (the Model reads them: projection.ts). A fact whose
// data doesn't check changes nothing here.
import { State } from "@livestore/livestore";
import type { EventData } from "../events";
import { nameOf } from "../buffers";
import { decodeData } from "./facts";

export const entries = State.SQLite.table({
  name: "entries",
  columns: {
    id: State.SQLite.text({ primaryKey: true }),
    text: State.SQLite.text(),
    /** Its own name (null: none, its first line labels it). */
    title: State.SQLite.text({ nullable: true }),
    attachments: State.SQLite.text({ default: "[]" }),
    createdAt: State.SQLite.text(),
    createdBy: State.SQLite.text(),
    versions: State.SQLite.integer({ default: 1 }),
    state: State.SQLite.text({ default: "none" }),
    outcome: State.SQLite.text({ nullable: true }),
    activeAt: State.SQLite.text(),
    deleted: State.SQLite.integer({ default: 0 }),
    crossed: State.SQLite.integer({ default: 0 }),
    /** Its stance as first felt, and the latest reading (`readSaid`: one was said, maybe null). */
    felt: State.SQLite.integer({ nullable: true }),
    read: State.SQLite.integer({ nullable: true }),
    readSaid: State.SQLite.integer({ default: 0 }),
  },
});

export const filings = State.SQLite.table({
  name: "filings",
  columns: {
    entry: State.SQLite.text(),
    thread: State.SQLite.text(),
    at: State.SQLite.text(),
    day: State.SQLite.text({ nullable: true }),
  },
  indexes: [
    { name: "filings_pair", columns: ["entry", "thread"], isUnique: true },
    { name: "filings_thread", columns: ["thread"] },
  ],
});

type Bind = Record<string, string | number | null>;
interface Op {
  sql: string;
  bindValues: Bind;
  writeTables: ReadonlySet<string>;
}
const E = new Set(["entries"]);
const F = new Set(["filings"]);
const EF = new Set(["entries", "filings"]);
const op = (sql: string, bindValues: Bind, writeTables = E): Op => ({ sql, bindValues, writeTables });

/** What each fact about entries does to the tables. */
const OPS: { [K in keyof EventData]?: (d: EventData[K], at: string, actor: string) => Op[] } = {
  create: (d, at, actor) => [
    op(
      `insert into entries (id, text, attachments, createdAt, createdBy, activeAt) values ($id, $text, $att, $at, $by, $at)
       on conflict (id) do nothing`,
      { id: d.entry, text: d.text, att: JSON.stringify(d.attachments ?? []), at, by: actor },
    ),
  ],
  edit: (d, at) => [
    op("update entries set text = $text, versions = versions + 1, activeAt = $at where id = $id", {
      id: d.entry,
      text: d.text,
      at,
    }),
  ],
  title: (d) => {
    const t = d.title?.trim(); // (only space is none)
    return [op("update entries set title = $t where id = $id", { id: d.entry, t: t?.length ? t : null })];
  },
  file: (d, at) => {
    const both =
      "exists (select 1 from entries where id = $e) and exists (select 1 from entries where id = $t) and $e <> $t";
    const b = { e: d.entry, t: d.thread, at, day: d.day ?? null };
    return [
      op(
        `insert into filings (entry, thread, at, day) select $e, $t, $at, $day where ${both} on conflict do nothing`,
        b,
        F,
      ),
      op(`update entries set activeAt = $at where id = $t and ${both}`, b, EF),
    ];
  },
  unfile: (d) => [op("delete from filings where entry = $e and thread = $t", { e: d.entry, t: d.thread }, F)],
  open: (d, at) => [
    op("update entries set state = 'open', outcome = null, activeAt = $at where id = $id", { id: d.entry, at }),
  ],
  resolve: (d, at) => [
    op("update entries set state = 'resolved', outcome = $o, activeAt = $at where id = $id", {
      id: d.entry,
      o: d.outcome,
      at,
    }),
  ],
  cross: (d) => [op("update entries set crossed = $on where id = $id", { id: d.entry, on: d.on ? 1 : 0 })],
  delete: (d) => [op("update entries set deleted = 1 where id = $id", { id: d.entry })],
  restore: (d) => [op("update entries set deleted = 0 where id = $id", { id: d.entry })],
  // A buffer's thread is named for its period, unless it has a name (docs/outliner.md).
  buffer: (d) =>
    d.thread
      ? [
          op("update entries set title = $t where id = $id and title is null", {
            id: d.thread,
            t: nameOf(d.span, d.of),
          }),
        ]
      : [],
  // (The first stance said is as felt; after that, readings: feel.ts.)
  feel: (d) => [
    op(
      `update entries set
         read = case when felt is null then read else $s end,
         readSaid = case when felt is null then readSaid else 1 end,
         felt = coalesce(felt, $s)
       where id = $id`,
      { id: d.entry, s: d.stance },
    ),
  ],
};

/** The statements a fact makes on the entries' tables (none for one that isn't theirs). */
export function entryOps(type: string, data: unknown, at: string, actor: string): Op[] {
  const make = (OPS as Record<string, ((d: never, at: string, actor: string) => Op[]) | undefined>)[type];
  if (!make) return [];
  const d = decodeData(type, data);
  return d === null ? [] : make(d as never, at, actor);
}
