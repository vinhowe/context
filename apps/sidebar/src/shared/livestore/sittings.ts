// Comparing's sittings as a table (stage 2, docs/livestore.md; what they mean: ranking.ts): each
// `compare` as it came, a thread's items and its choices, in order. Scores are worked out from
// them when asked, never stored.
import { State } from "@livestore/livestore";
import type { EventData } from "../events";
import type { Bind } from "./projection";

export const sittings = State.SQLite.table({
  name: "sittings",
  columns: {
    thread: State.SQLite.text(),
    items: State.SQLite.text(),
    picks: State.SQLite.text(),
  },
  indexes: [{ name: "sittings_thread", columns: ["thread"] }],
});

const W = new Set(["sittings"]);

/** What a checked `compare` does: one more sitting. */
export function sittingOps(
  type: string,
  data: unknown,
): { sql: string; bindValues: Bind; writeTables: ReadonlySet<string> }[] {
  if (type !== "compare") return [];
  const d = data as EventData["compare"];
  return [
    {
      sql: "insert into sittings (thread, items, picks) values ($t, $items, $picks)",
      bindValues: { t: d.thread, items: JSON.stringify(d.items), picks: JSON.stringify(d.picks) },
      writeTables: W,
    },
  ];
}
