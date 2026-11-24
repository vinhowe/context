// Pins as a table (stage 2, docs/livestore.md; what they mean: pins.ts): per entry and thread
// ("" for overall), the latest pin stands, renewing keeping when it was first pinned; only for an
// entry, and a thread, made already. A row's place is the order first pinned.
import { State } from "@livestore/livestore";
import type { EventData } from "../events";
import type { Bind } from "./projection";

export const pins = State.SQLite.table({
  name: "pins",
  columns: {
    entry: State.SQLite.text(),
    /** "": overall. */
    thread: State.SQLite.text(),
    until: State.SQLite.text({ nullable: true }),
    since: State.SQLite.text(),
  },
  indexes: [{ name: "pins_key", columns: ["thread", "entry"], isUnique: true }],
});

interface Op {
  sql: string;
  bindValues: Bind;
  writeTables: ReadonlySet<string>;
}
const W = new Set(["pins"]);
const made = (id: string) => `exists (select 1 from entries where id = ${id})`;

const OPS: {
  pin: (d: EventData["pin"], at: string) => Op;
  unpin: (d: EventData["unpin"]) => Op;
} = {
  pin: (d, at) => ({
    sql: `insert into pins (entry, thread, until, since) select $e, $t, $until, $at
          where ${made("$e")} and ($t = '' or ${made("$t")})
          on conflict (thread, entry) do update set until = excluded.until`,
    bindValues: { e: d.entry, t: d.thread ?? "", until: d.until, at },
    writeTables: W,
  }),
  unpin: (d) => ({
    sql: "delete from pins where thread = $t and entry = $e",
    bindValues: { e: d.entry, t: d.thread ?? "" },
    writeTables: W,
  }),
};

/** The statement a checked pin or unpin makes (none for another fact). */
export function pinOps(type: string, d: unknown, at: string): Op[] {
  if (type === "pin") return [OPS.pin(d as EventData["pin"], at)];
  if (type === "unpin") return [OPS.unpin(d as EventData["unpin"])];
  return [];
}
