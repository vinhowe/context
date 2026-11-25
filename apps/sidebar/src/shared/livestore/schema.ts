// The log as LiveStore holds it (docs/livestore.md): each fact type an event of the same name, and
// a fact of a type this version doesn't know (a newer device's) as `other`, carried along all the
// same. What an event carries is the fact as the hub keeps it, less its type; its data is checked
// where it's read (facts.ts), so a fact this version can't read never stops the log.
//
// The projection: each fact's statements on the projection's tables (ops.ts), which the Model
// reads (projection.ts).
import { Events, makeSchema, Schema, State } from "@livestore/livestore";
import type { EventType } from "../events";
import { factOps, TABLES } from "./ops";
import { DATA } from "./facts";

/** A fact, as an event carries it. */
const Carried = Schema.Struct({
  id: Schema.String,
  at: Schema.String,
  actor: Schema.String,
  device: Schema.String,
  data: Schema.Unknown,
  /** Only on `other`, a fact of a type this version doesn't know: its type. */
  type: Schema.optional(Schema.String),
});

const TYPES = Object.keys(DATA) as EventType[];

const event = (name: string) => Events.synced({ name, schema: Carried });

export const events = {
  ...(Object.fromEntries(TYPES.map((t) => [t, event(t)])) as Record<EventType, ReturnType<typeof event>>),
  other: event("other"),
};

const materializers = State.SQLite.materializers(events, {
  ...Object.fromEntries(TYPES.map((t) => [t, (a: typeof Carried.Type) => factOps(t, a.data, a)])),
  // (A fact of a type this version doesn't know changes nothing here: it's kept in the log.)
  other: () => [],
});

export const schema = makeSchema({
  events,
  state: State.SQLite.makeState({ tables: TABLES, materializers }),
});
