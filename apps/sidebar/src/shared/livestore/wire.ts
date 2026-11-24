// Facts between the hub's form and LiveStore's (docs/livestore.md). The hub keeps a fact as the
// device made it, plus the LiveStore session that made it (`session`): LiveStore knows its own
// facts coming back by their client (the device), session, name and what they carry.
import type { LiveStoreEvent } from "@livestore/common/schema";
import { EventSequenceNumber } from "@livestore/common/schema";
import { DATA } from "./facts";

/** A fact the hub sent: an object with an id, a time and a type, at least (the hub checks). */
export type HubFact = { id: string; at: string; type: string } & Record<string, unknown>;

/** A fact from before facts carried their session, or made outside LiveStore (the phone). */
const NO_SESSION = "-";

const str = (v: unknown, or: string): string => (typeof v === "string" ? v : or);

/** The hub's fact at `seq`, as LiveStore's. A type this version doesn't know goes as `other`. */
export function toLive(f: HubFact, seq: number): LiveStoreEvent.Global.Encoded {
  const known = Object.hasOwn(DATA, f.type);
  const { type: _type, session, ...rest } = f;
  const device = str(f.device, "?");
  const args = { ...rest, actor: str(f.actor, "?"), device, ...(known ? {} : { type: f.type }) };
  return {
    name: known ? f.type : "other",
    args,
    seqNum: EventSequenceNumber.Global.make(seq),
    parentSeqNum: EventSequenceNumber.Global.make(seq - 1),
    clientId: device,
    sessionId: str(session, NO_SESSION),
  };
}

/** One of this device's facts, as the hub keeps it. */
export function toHub(e: LiveStoreEvent.Global.Encoded): HubFact {
  const args = e.args as Record<string, unknown>;
  const type = e.name === "other" ? str(args.type, "other") : e.name;
  const { type: _type, ...rest } = args;
  return { ...rest, id: str(args.id, ""), at: str(args.at, ""), type, session: e.sessionId };
}
