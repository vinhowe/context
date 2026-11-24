// The projection on a plain SQLite in Node (projection.ts): the same tables and statements LiveStore
// keeps in the renderer, for the tests, the gateway and the perf kit. In memory, rebuilt from the
// facts each time it's made.
import { createRequire } from "node:module";
import type * as NodeSqlite from "node:sqlite";
import { createTable } from "@livestore/common/sql-queries";
import { Model, type Ev } from "../model";
import { entries, entryOps, filings } from "./entries";
import type { Bind, Projection } from "./projection";

// (Required, not imported: Vite 5, which runs the tests, doesn't know node:sqlite yet.)
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof NodeSqlite;

const TABLES = [entries, filings];

/** The tables' `create` statements, their indexes too. */
function ddl(): string[] {
  return TABLES.flatMap((t) => {
    const def = t.sqliteDef;
    const indexes = (def.indexes ?? []).map(
      (i) =>
        `create ${i.isUnique ? "unique " : ""}index if not exists ${i.name} on ${def.name} (${i.columns.join(", ")})`,
    );
    return [createTable({ table: def, tableName: def.name }), ...indexes];
  });
}

/** Only the values a statement names (node:sqlite refuses the rest; LiveStore's SQLite doesn't). */
const named = (sql: string, bind: Bind): Bind =>
  Object.fromEntries(
    Object.entries(bind).filter(
      ([k]) => sql.includes(`$${k} `) || sql.includes(`$${k},`) || sql.includes(`$${k})`) || sql.endsWith(`$${k}`),
    ),
  );

export class LocalProjection implements Projection {
  private readonly db = new DatabaseSync(":memory:");

  constructor() {
    for (const s of ddl()) this.db.exec(s);
  }

  put(e: Ev): void {
    for (const op of entryOps(e.type, e.data, e.at, e.actor)) this.db.prepare(op.sql).run(named(op.sql, op.bindValues));
  }

  rows(sql: string, bind: Bind): readonly unknown[] {
    return this.db.prepare(sql).all(named(sql, bind));
  }
}

/** A model over a projection of its own, here: give it facts with `apply`. */
export const localModel = (): Model => new Model(new LocalProjection());

/** The model of `evs`, applied in the order they come (the hub's). */
export function modelOf(evs: Iterable<Ev>): Model {
  const m = localModel();
  for (const e of evs) m.apply(e);
  return m;
}
