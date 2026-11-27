// What stands, per thing, as the latest said of it (stage 2, docs/livestore.md): a prediction per
// entry, a to-do per entry, privacy per thread, a thread's order, an entry's due day, a challenge's
// answer per day and its reminder, a day's order, where the parts of the day start from a day on.
// One table, by kind and thing; each fact replaces what stood, or takes it away.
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

export type Kind =
  "predict" | "todo" | "private" | "order" | "due" | "report" | "remind" | "arrange" | "divide" | "schedule" | "agent";

interface Op {
  sql: string;
  bindValues: Bind;
  writeTables: ReadonlySet<string>;
}
const W = new Set(["standing"]);

/** It stands now (`made`: only if that entry was made already, by the order; `valueSql`: the value
 *  worked out in SQL, from what stands when it's said). */
const put = (kind: Kind, key: string, value: unknown, o: { made?: string; valueSql?: string } = {}): Op => ({
  sql: `insert into standing (kind, key, value) select $kind, $key, ${o.valueSql ?? "$value"}
        ${o.made === undefined ? "" : "where exists (select 1 from entries where id = $entry)"}
        on conflict (kind, key) do update set value = excluded.value`,
  bindValues: { kind, key, value: JSON.stringify(value), ...(o.made === undefined ? {} : { entry: o.made }) },
  writeTables: W,
});

/** An answer: its words, whether it went as predicted, and the prediction standing as it's written. */
const ANSWER = `json_object('day', json_extract($value, '$.day'), 'words', json_extract($value, '$.words'),
  'matched', json_extract($value, '$.matched'),
  'predicted', coalesce((select json_extract(value, '$') from standing where kind = 'predict' and key = $entry), ''))`;

/** Nothing stands any more. */
const gone = (kind: Kind, key: string): Op => ({
  sql: "delete from standing where kind = $kind and key = $key",
  bindValues: { kind, key },
  writeTables: W,
});

/** Who said a fact, and from where. */
interface Said {
  device: string;
}

const OPS: { [K in Kind]: (d: EventData[K], said: Said) => Op } = {
  predict: (d) => (d.words ? put("predict", d.entry, d.words, { made: d.entry }) : gone("predict", d.entry)),
  todo: (d) => (d.on ? put("todo", d.entry, true) : gone("todo", d.entry)),
  private: (d) => (d.on ? put("private", d.thread, true) : gone("private", d.thread)),
  order: (d) => (d.order.length ? put("order", d.thread, d.order) : gone("order", d.thread)),
  arrange: (d) => (d.order.length ? put("arrange", d.day, d.order) : gone("arrange", d.day)),
  divide: ({ from, ...division }) => put("divide", from, division),
  schedule: (d) =>
    d.opens === null ? gone("schedule", d.entry) : put("schedule", d.entry, d.opens, { made: d.entry }),
  report: (d) =>
    d.words
      ? put(
          "report",
          `${d.entry} ${d.day}`,
          { day: d.day, words: d.words, ...(d.matched ? { matched: d.matched } : {}) },
          { made: d.entry, valueSql: ANSWER },
        )
      : gone("report", `${d.entry} ${d.day}`),
  remind: (d, said) =>
    d.at ? put("remind", d.entry, { at: d.at, device: said.device }, { made: d.entry }) : gone("remind", d.entry),
  due: (d) => {
    if (d.day === null) return gone("due", d.entry);
    return put("due", d.entry, {
      ...(d.day === undefined ? {} : { day: d.day }),
      ...(d.lead === undefined ? {} : { lead: d.lead }),
    });
  },
  agent: (d) => (d.session ? put("agent", d.entry, d.session) : gone("agent", d.entry)),
};

const isKind = (type: string): type is Kind => Object.hasOwn(OPS, type);

/** The statement a checked fact makes here (none for one of another kind). */
export function standingOps(type: string, data: unknown, said: Said): Op[] {
  return isKind(type) ? [(OPS[type] as (d: unknown, said: Said) => Op)(data, said)] : [];
}

/** What stands of one kind, read from the table when first asked (and again once a fact of that
 *  kind has come: `stale`), each value checked (`check`: null if it isn't what it should be). */
export class Standing<T> {
  private kept: Map<string, T> | null = null;

  private readonly kind: Kind;
  private readonly rows: (kind: Kind) => readonly unknown[];
  private readonly check: (v: unknown) => T | null;

  constructor(kind: Kind, rows: (kind: Kind) => readonly unknown[], check: (v: unknown) => T | null) {
    this.kind = kind;
    this.rows = rows;
    this.check = check;
  }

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

  entries(): [string, T][] {
    return [...this.all()];
  }
}
