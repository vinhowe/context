// The log as LiveStore holds it (docs/livestore.md): each fact type an event of the same name, and
// a fact of a type this version doesn't know (a newer device's) as `other`, carried along all the
// same. What an event carries is the fact as the hub keeps it, less its type; its data is checked
// where it's read (facts.ts), so a fact this version can't read never stops the log.
//
// Stage 1 of the projection: every fact a row of `facts`, in LiveStore's order (the hub's, then
// this device's own not yet confirmed), which is read into the Model as before (feed.ts). Stage 2:
// the projection in tables of its own, a part at a time (entries.ts).
import { Events, makeSchema, Schema, State } from "@livestore/livestore";
import type { EventType } from "../events";
import { entries, entryOps, filings } from "./entries";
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

export const facts = State.SQLite.table({
  name: "facts",
  columns: {
    id: State.SQLite.text({ primaryKey: true }),
    type: State.SQLite.text(),
    at: State.SQLite.text(),
    actor: State.SQLite.text(),
    device: State.SQLite.text(),
    data: State.SQLite.text(),
  },
});

// (A row's place is its rowid: rows go in as LiveStore applies facts, and a rebase takes rows out
// and puts them back in its new order. A materializer may read nothing but the fact itself, or the
// device and LiveStore's leader would disagree: so not its sequence number.)
const row = (type: string, a: typeof Carried.Type) =>
  facts
    .insert({
      id: a.id,
      type,
      at: a.at,
      actor: a.actor,
      device: a.device,
      data: JSON.stringify(a.data),
    })
    .onConflict("id", "ignore");

const materializers = State.SQLite.materializers(events, {
  ...Object.fromEntries(
    TYPES.map((t) => [t, (a: typeof Carried.Type) => [row(t, a), ...entryOps(t, a.data, a.at, a.actor)]]),
  ),
  other: (a: typeof Carried.Type) => row(a.type ?? "other", a),
});

export const schema = makeSchema({
  events,
  state: State.SQLite.makeState({ tables: { facts, entries, filings }, materializers }),
});
