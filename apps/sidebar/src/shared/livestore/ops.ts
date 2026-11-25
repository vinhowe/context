// Every statement a fact makes on the projection's tables (entries.ts, standing.ts, pinned.ts,
// buffered.ts, sittings.ts, planned.ts, tasklog.ts), its data checked first (facts.ts): one that
// doesn't check makes none. Each table a fact writes counts it (`changes`), and each entry it
// changes is stamped (touched.ts): what the renderer watches to know what to read again.
import { State } from "@livestore/livestore";
import { entries, entryOps, filings } from "./entries";
import { decodeData } from "./facts";
import { bufferOps, buffers } from "./buffered";
import { pinOps, pins } from "./pinned";
import { outcomes, planItems, planOps } from "./planned";
import { sittingOps, sittings } from "./sittings";
import { taskFacts, taskOps } from "./tasklog";
import { standing, standingOps } from "./standing";
import { touchedTable, touched, touchOps } from "./touched";

/** How many facts have written each table: watched, a counter moving says the table changed. */
const changes = State.SQLite.table({
  name: "changes",
  columns: { t: State.SQLite.text({ primaryKey: true }), n: State.SQLite.integer() },
});

/** The projection's tables. */
export const TABLES = {
  entries,
  filings,
  standing,
  pins,
  buffers,
  sittings,
  planItems,
  outcomes,
  taskFacts,
  changes,
  touched: touchedTable,
};

const counted = (t: string) => ({
  sql: "insert into changes (t, n) values ($t, 1) on conflict (t) do update set n = n + 1",
  bindValues: { t },
  writeTables: new Set(["changes"]),
});

/** Which fact, who said it, when, and from where. */
export interface Said {
  id: string;
  at: string;
  actor: string;
  device: string;
}

export function factOps(type: string, data: unknown, said: Said) {
  const ops = tableOps(type, data, said);
  const written = writes(ops);
  const stamped = written.has("entries") || written.has("filings") ? touched(type, data) : [];
  return [...ops, ...[...written].map(counted), ...touchOps(stamped)];
}

/** The tables these statements write. */
const writes = (ops: readonly { writeTables: ReadonlySet<string> }[]): Set<string> =>
  new Set(ops.flatMap((o) => [...o.writeTables]));

/** The tables a fact writes. */
export const tablesOf = (type: string, data: unknown, said: Said): Set<string> => writes(tableOps(type, data, said));

function tableOps(type: string, data: unknown, said: Said) {
  const { at, actor, device } = said;
  const d = decodeData(type, data);
  if (d === null) return [];
  return [
    ...entryOps(type, d, at, actor),
    ...standingOps(type, d, { device }),
    ...pinOps(type, d, at),
    ...bufferOps(type, d),
    ...sittingOps(type, d),
    ...planOps(type, d, at),
    ...taskOps(type, d, { id: said.id, at, actor, device }),
  ];
}
