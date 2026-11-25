// Tasks' facts as a table (stage 2, docs/livestore.md; what they mean: tasks.ts): each as it came,
// in order (a `name` only for an entry made already). How tasks stand (current, their stretches,
// said after the fact and over) is worked out from them when asked, as comparing's scores are.
import { State } from "@livestore/livestore";
import type { Bind } from "./projection";

export const taskFacts = State.SQLite.table({
  name: "task_facts",
  columns: {
    id: State.SQLite.text({ primaryKey: true }),
    type: State.SQLite.text(),
    at: State.SQLite.text(),
    actor: State.SQLite.text(),
    device: State.SQLite.text(),
    data: State.SQLite.text(),
  },
});

const TASK_TYPES = new Set(["task", "back", "leave", "name", "drop"]);
const W = new Set(["task_facts"]);

/** What a checked task fact does: one more in the table. */
export function taskOps(
  type: string,
  d: unknown,
  said: { id: string; at: string; actor: string; device: string },
): { sql: string; bindValues: Bind; writeTables: ReadonlySet<string> }[] {
  if (!TASK_TYPES.has(type)) return [];
  const entry = type === "name" ? (d as { entry: string }).entry : null;
  return [
    {
      sql: `insert into task_facts (id, type, at, actor, device, data)
            select $id, $type, $at, $actor, $device, $data
            where $entry is null or exists (select 1 from entries where id = $entry)
            on conflict (id) do nothing`,
      bindValues: { ...said, type, data: JSON.stringify(d), entry },
      writeTables: W,
    },
  ];
}
