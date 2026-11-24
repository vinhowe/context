// Buffers as a table (stage 2, docs/livestore.md; what they mean: buffers.ts): a row for each thread
// that's been a period's buffer (its place: the order first made one), `now` on the one it is now,
// `latest` counting up as each is said, so a thread's period is the one said of it last.
import { State } from "@livestore/livestore";
import type { EventData } from "../events";
import type { Bind } from "./projection";

export const buffers = State.SQLite.table({
  name: "buffers",
  columns: {
    span: State.SQLite.text(),
    of: State.SQLite.text(),
    thread: State.SQLite.text(),
    now: State.SQLite.integer({ default: 0 }),
    latest: State.SQLite.integer({ default: 0 }),
  },
  indexes: [{ name: "buffers_key", columns: ["span", "of", "thread"], isUnique: true }],
});

interface Op {
  sql: string;
  bindValues: Bind;
  writeTables: ReadonlySet<string>;
}
const W = new Set(["buffers"]);
const op = (sql: string, bindValues: Bind): Op => ({ sql, bindValues, writeTables: W });

/** What a checked `buffer` does: the period's one now, unset (null) or this thread. */
export function bufferOps(type: string, data: unknown): Op[] {
  if (type !== "buffer") return [];
  const d = data as EventData["buffer"];
  const unset = op("update buffers set now = 0 where span = $s and of = $o", { s: d.span, o: d.of });
  if (!d.thread) return [unset];
  return [
    unset,
    op(
      `insert into buffers (span, of, thread, now, latest)
       values ($s, $o, $t, 1, (select coalesce(max(latest), 0) + 1 from buffers))
       on conflict (span, of, thread) do update set now = 1, latest = excluded.latest`,
      { s: d.span, o: d.of, t: d.thread },
    ),
  ];
}
