// Each fact's data, as a schema (docs/livestore.md): what comes from the hub is unknown until it's
// checked against these. They say what events.ts says, and the types below fail if they ever
// don't. (Lenient where the log is: an optional field may be there as undefined.)
import { Schema as S } from "effect";
import type { Ev, EventData, EventType } from "../events";

const Id = S.String;
const Day = S.String;
const Stance = S.Literals([1, 2, 3, 4, 5]);
const opt = S.optional;

const AgentSession = S.Struct({
  environmentId: S.String,
  threadId: S.String,
});

const Attachment = S.Struct({
  kind: S.Literal("image"),
  sha: S.String,
  ext: S.String,
  width: opt(S.Number),
  height: opt(S.Number),
});

const ENTRY = {
  create: S.Struct({ entry: Id, text: S.String, attachments: opt(S.Array(Attachment)) }),
  edit: S.Struct({ entry: Id, text: S.String }),
  title: S.Struct({ entry: Id, title: S.NullOr(S.String) }),
  file: S.Struct({ entry: Id, thread: Id, day: opt(Day) }),
  unfile: S.Struct({ entry: Id, thread: Id }),
  open: S.Struct({ entry: Id }),
  resolve: S.Struct({ entry: Id, outcome: S.Literals(["done", "let_go"]) }),
  cross: S.Struct({ entry: Id, on: S.Boolean }),
  delete: S.Struct({ entry: Id }),
  restore: S.Struct({ entry: Id }),
  private: S.Struct({ thread: Id, on: S.Boolean }),
  feel: S.Struct({ entry: Id, stance: S.NullOr(Stance) }),
  order: S.Struct({ thread: Id, order: S.Array(Id) }),
  todo: S.Struct({ entry: Id, on: S.Boolean }),
  agent: S.Struct({ entry: Id, session: S.NullOr(AgentSession) }),
};

const PLAN = {
  commit: S.Struct({
    entry: Id,
    day: Day,
    limit: opt(S.Number),
    at: opt(S.String),
    aim: opt(Id),
    part: opt(S.String),
    with: opt(Id),
  }),
  decline: S.Struct({ entry: Id, day: Day }),
  uncommit: S.Struct({ entry: Id, day: Day, off: opt(S.Boolean) }),
  mark: S.Struct({
    entry: Id,
    day: Day,
    outcome: S.NullOr(S.Literals(["done", "skipped", "slipped"])),
    at: opt(S.String),
    early: opt(S.Boolean),
  }),
  schedule: S.Struct({ entry: Id, opens: S.NullOr(Day) }),
  arrange: S.Struct({ day: Day, order: S.Array(Id) }),
  divide: S.Struct({ from: Day, morning: S.String, afternoon: S.String, evening: S.String, end: S.String }),
  pin: S.Struct({ entry: Id, thread: S.NullOr(Id), until: S.NullOr(Day) }),
  unpin: S.Struct({ entry: Id, thread: S.NullOr(Id) }),
  due: S.Struct({ entry: Id, day: opt(S.NullOr(Day)), lead: opt(S.Number) }),
};

const TIME = {
  task: S.Struct({
    color: S.Number,
    from: S.NullOr(Id),
    at: opt(S.String),
    alongside: opt(S.Boolean),
    name: opt(Id),
  }),
  back: S.Struct({ task: opt(Id), at: opt(S.String), alongside: opt(S.Boolean) }),
  leave: S.Struct({ task: Id, at: opt(S.String) }),
  name: S.Struct({ task: Id, entry: Id }),
  drop: S.Struct({ task: Id }),
};

const OTHER = {
  compare: S.Struct({ thread: Id, items: S.Array(Id), picks: S.Array(S.Number) }),
  predict: S.Struct({ entry: Id, words: S.String }),
  report: S.Struct({
    entry: Id,
    day: Day,
    words: S.String,
    matched: opt(S.Literals(["yes", "partly", "no"])),
  }),
  remind: S.Struct({ entry: Id, at: S.NullOr(S.String) }),
  buffer: S.Struct({ thread: S.NullOr(Id), span: S.Literals(["day", "week", "month"]), of: S.String }),
};

/** Every fact type's data. */
export const DATA = { ...ENTRY, ...PLAN, ...TIME, ...OTHER };

// The schemas and events.ts agree both ways (a readonly array aside: a schema's arrays are).
type Loose<T> = T extends readonly (infer U)[]
  ? Loose<U>[]
  : T extends object
    ? { -readonly [K in keyof T]: Loose<T[K]> }
    : T;
type Disagree = {
  [K in EventType]: [EventData[K]] extends [Loose<(typeof DATA)[K]["Type"]>]
    ? [Loose<(typeof DATA)[K]["Type"]>] extends [EventData[K]]
      ? never
      : K
    : K;
}[EventType];
type Holds<T extends true> = T;
type _Agree = Holds<[Disagree] extends [never] ? true : Disagree>;
type _Covers = Holds<EventType extends keyof typeof DATA ? true : false>;

const isType = (t: unknown): t is EventType => typeof t === "string" && Object.hasOwn(DATA, t);
const isString = (v: unknown): v is string => typeof v === "string";

/** A fact's data checked against its type's schema: null if the type is unknown or it doesn't
 *  say what its type does. */
export function decodeData(type: string, data: unknown): unknown {
  if (!isType(type)) return null;
  const got = S.decodeUnknownOption(DATA[type])(data);
  return got._tag === "None" ? null : got.value;
}

/** A fact from outside, checked: null if it isn't one this version knows (an unknown type, from a
 *  newer device, or data that doesn't say what its type does). */
export function checkFact(v: unknown): Ev | null {
  if (typeof v !== "object" || v === null) return null;
  const e = v as Record<string, unknown>;
  if (!isType(e.type) || !isString(e.id) || !isString(e.at) || !isString(e.actor) || !isString(e.device)) return null;
  const data = S.decodeUnknownOption(DATA[e.type])(e.data);
  if (data._tag === "None") return null;
  return { id: e.id, type: e.type, at: e.at, actor: e.actor, device: e.device, data: data.value } as Ev;
}
