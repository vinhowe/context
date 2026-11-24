// What stands, per thing, as the latest said of it (stage 2, docs/livestore.md): a prediction per
// entry, a to-do per entry, privacy per thread, a thread's order, an entry's due day. One table,
// by kind and thing; each fact replaces what stood, or takes it away.
import { State } from "@livestore/livestore";
import type { EventData } from "../events";
import type { Bind } from "./projection";

export const standing = State.SQLite.table({
  name: "standing",
  columns: {
    kind: State.SQLite.text(),
    key: State.SQLite.text(),
    value: State.SQLite.text(),
  },
  indexes: [{ name: "standing_key", columns: ["kind", "key"], isUnique: true }],
});

export type Kind = "predict" | "todo" | "private" | "order" | "due";

interface Op {
  sql: string;
  bindValues: Bind;
  writeTables: ReadonlySet<string>;
}
const W = new Set(["standing"]);

/** It stands now (`made`: only for an entry made already, by the order). */
const put = (kind: Kind, key: string, value: unknown, made = false): Op => ({
  sql: `insert into standing (kind, key, value) select $kind, $key, $value
        ${made ? "where exists (select 1 from entries where id = $key)" : ""}
        on conflict (kind, key) do update set value = excluded.value`,
  bindValues: { kind, key, value: JSON.stringify(value) },
  writeTables: W,
});

/** Nothing stands any more. */
const gone = (kind: Kind, key: string): Op => ({
  sql: "delete from standing where kind = $kind and key = $key",
  bindValues: { kind, key },
  writeTables: W,
});

const OPS: { [K in Kind]: (d: EventData[K]) => Op } = {
  predict: (d) => (d.words ? put("predict", d.entry, d.words, true) : gone("predict", d.entry)),
  todo: (d) => (d.on ? put("todo", d.entry, true) : gone("todo", d.entry)),
  private: (d) => (d.on ? put("private", d.thread, true) : gone("private", d.thread)),
  order: (d) => (d.order.length ? put("order", d.thread, d.order) : gone("order", d.thread)),
  due: (d) => {
    if (d.day === null) return gone("due", d.entry);
    return put("due", d.entry, {
      ...(d.day === undefined ? {} : { day: d.day }),
      ...(d.lead === undefined ? {} : { lead: d.lead }),
    });
  },
};

export const isKind = (type: string): type is Kind => Object.hasOwn(OPS, type);

/** The statement a checked fact makes here (none for one of another kind). */
export function standingOps(type: string, data: unknown): Op[] {
  return isKind(type) ? [(OPS[type] as (d: unknown) => Op)(data)] : [];
}

/** What stands of one kind, read from the table when first asked (and again once a fact of that
 *  kind has come: `stale`), each value checked (`check`: null if it isn't what it should be). */
export class Standing<T> {
  private kept: Map<string, T> | null = null;

  constructor(
    private readonly kind: Kind,
    private readonly rows: (kind: Kind) => readonly unknown[],
    private readonly check: (v: unknown) => T | null,
  ) {}

  stale(): void {
    this.kept = null;
  }

  private all(): Map<string, T> {
    if (this.kept) return this.kept;
    const out = new Map<string, T>();
    for (const r of this.rows(this.kind)) {
      if (typeof r !== "object" || r === null) continue;
      const { key, value } = r as Record<string, unknown>;
      if (typeof key !== "string" || typeof value !== "string") continue;
      const v = this.check(JSON.parse(value));
      if (v !== null) out.set(key, v);
    }
    return (this.kept = out);
  }

  get(key: string): T | undefined {
    return this.all().get(key);
  }

  keys(): string[] {
    return [...this.all().keys()];
  }
}
