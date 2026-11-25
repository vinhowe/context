// Plans as tables (stage 2, docs/livestore.md; what they mean: plan.ts): each day's choices, per
// entry and day the latest standing (a commit or a decline keeping when it was first chosen; an
// uncommit taking it off, so choosing it again starts afresh), and how it went per entry and day,
// on the plan or not. Only for an entry made already, by the order (what's put off until a day is a
// kind of `standing`).
import { State } from "@livestore/livestore";
import type { EventData } from "../events";
import type { Bind } from "./projection";

export const planItems = State.SQLite.table({
  name: "plan_items",
  columns: {
    day: State.SQLite.text(),
    entry: State.SQLite.text(),
    choice: State.SQLite.text(),
    limitMin: State.SQLite.integer({ nullable: true }),
    at: State.SQLite.text({ nullable: true }),
    aim: State.SQLite.text({ nullable: true }),
    part: State.SQLite.text({ nullable: true }),
    alongside: State.SQLite.text({ nullable: true }),
    outcome: State.SQLite.text({ nullable: true }),
    doneAt: State.SQLite.text({ nullable: true }),
    early: State.SQLite.integer({ nullable: true }),
    markedAt: State.SQLite.text({ nullable: true }),
    since: State.SQLite.text(),
  },
  indexes: [
    { name: "plan_items_key", columns: ["day", "entry"], isUnique: true },
    { name: "plan_items_entry", columns: ["entry"] },
  ],
});

export const outcomes = State.SQLite.table({
  name: "outcomes",
  columns: {
    entry: State.SQLite.text(),
    day: State.SQLite.text(),
    outcome: State.SQLite.text(),
  },
  indexes: [{ name: "outcomes_key", columns: ["entry", "day"], isUnique: true }],
});

interface Op {
  sql: string;
  bindValues: Bind;
  writeTables: ReadonlySet<string>;
}
const P = new Set(["plan_items"]);
const PO = new Set(["plan_items", "outcomes"]);
const MADE = "exists (select 1 from entries where id = $e)";

const choose = (choice: "in" | "out", details: string): string =>
  `insert into plan_items (day, entry, choice, limitMin, at, aim, part, alongside, since)
   select $day, $e, '${choice}', $limit, $at, $aim, $part, $with, $since where ${MADE}
   on conflict (day, entry) do update set choice = '${choice}', ${details}`;

const DETAILS = "limitMin = $limit, at = $at, aim = $aim, part = $part, alongside = $with";

const OPS: {
  commit: (d: EventData["commit"], at: string) => Op[];
  decline: (d: EventData["decline"], at: string) => Op[];
  uncommit: (d: EventData["uncommit"]) => Op[];
  mark: (d: EventData["mark"], at: string) => Op[];
} = {
  commit: (d, since) => [
    {
      sql: choose("in", DETAILS),
      bindValues: {
        day: d.day,
        e: d.entry,
        limit: d.limit ?? null,
        at: d.at ?? null,
        aim: d.aim ?? null,
        part: d.part ?? null,
        with: d.with ?? null,
        since,
      },
      writeTables: P,
    },
  ],
  decline: (d, since) => [
    {
      sql: choose("out", DETAILS),
      bindValues: { day: d.day, e: d.entry, limit: null, at: null, aim: null, part: null, with: null, since },
      writeTables: P,
    },
  ],
  uncommit: (d) => [
    {
      sql: "delete from plan_items where day = $day and entry = $e",
      bindValues: { day: d.day, e: d.entry },
      writeTables: P,
    },
  ],
  mark: (d, markedAt) => {
    const b = {
      day: d.day,
      e: d.entry,
      o: d.outcome,
      at: d.at ?? null,
      early: d.early === undefined ? null : d.early ? 1 : 0,
      markedAt,
    };
    return [
      d.outcome
        ? {
            sql: `insert into outcomes (entry, day, outcome) values ($e, $day, $o)
                  on conflict (entry, day) do update set outcome = excluded.outcome`,
            bindValues: b,
            writeTables: PO,
          }
        : { sql: "delete from outcomes where entry = $e and day = $day", bindValues: b, writeTables: PO },
      {
        sql: `update plan_items set outcome = $o,
                doneAt = case when $o is null then null else $at end,
                early = case when $o is null then null else $early end,
                markedAt = case when $o is null then null else $markedAt end
              where day = $day and entry = $e`,
        bindValues: b,
        writeTables: P,
      },
    ];
  },
};

/** What a checked plan fact does (none for another fact). */
export function planOps(type: string, d: unknown, at: string): Op[] {
  switch (type) {
    case "commit":
      return OPS.commit(d as EventData["commit"], at);
    case "decline":
      return OPS.decline(d as EventData["decline"], at);
    case "uncommit":
      return OPS.uncommit(d as EventData["uncommit"]);
    case "mark":
      return OPS.mark(d as EventData["mark"], at);
    default:
      return [];
  }
}
