// Which entries the facts touched, in the order they did (docs/livestore.md): each fact that
// changes an entry, or a thread's members or name, stamps it here with a number that only grows.
// SQLite's autoincrement keeps its count apart from the rows (in sqlite_sequence), which a
// rebase's rollback doesn't wind back (LiveStore undoes a fact with its changeset, and changesets
// leave sqlite_sequence alone): so a fact replayed after a rollback is stamped anew, above any
// number given before. Whoever reads the entries can read again just those stamped since it last
// looked, whatever made them: this window, another window, the hub, a rebase.
import { State } from "@livestore/livestore";
import type { Id } from "../events";

export const touchedTable = State.SQLite.table({
  name: "touched",
  columns: {
    n: State.SQLite.integer({ primaryKey: true, autoIncrement: true }),
    id: State.SQLite.text(),
  },
  indexes: [{ name: "touched_id", columns: ["id"], isUnique: true }],
});

const T = new Set(["touched"]);

/** The stamps for these entries: each one's row taken out and put back, so its number is new. */
export const touchOps = (ids: readonly Id[]) =>
  ids.map((id) => ({ sql: "insert or replace into touched (id) values ($id)", bindValues: { id }, writeTables: T }));

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const idOf = (data: unknown, k: string): Id | null =>
  isRecord(data) && typeof data[k] === "string" && data[k] ? data[k] : null;

/** Facts that change one entry: their `entry`. */
const ONE = new Set(["create", "edit", "title", "open", "resolve", "cross", "delete", "restore", "feel"]);

/** The entries a fact can change (an entry, or a thread whose members or name it changes): the
 *  facts entries.ts writes the entries and filings for. */
export function touched(type: string, data: unknown): Id[] {
  const [entry, thread] = [idOf(data, "entry"), idOf(data, "thread")];
  if (ONE.has(type) && entry) return [entry];
  if ((type === "file" || type === "unfile") && entry && thread) return [entry, thread];
  if (type === "buffer" && thread) return [thread];
  return [];
}
