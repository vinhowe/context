// What the hub says over its websocket (hub/src/protocol.ts), checked: it's from outside.

/** A fact the hub sent: an object with an id, a time and a type, at least (the hub checks). */
export type HubFact = { id: string; at: string; type: string } & Record<string, unknown>;

export type HubSaid =
  | { t: "events"; events: HubFact[]; seq: number; hub?: string; head?: number }
  | { t: "ack"; ids: string[] }
  | { t: "behind"; seq: number }
  | { t: "error"; message: string };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

const isFact = (v: unknown): v is HubFact =>
  isRecord(v) && typeof v.id === "string" && typeof v.at === "string" && typeof v.type === "string";

const optional = (v: unknown, type: "string" | "number"): boolean => v === undefined || typeof v === type;

function events(m: Record<string, unknown>): HubSaid | null {
  if (!Array.isArray(m.events) || !m.events.every(isFact) || typeof m.seq !== "number") return null;
  if (!optional(m.hub, "string") || !optional(m.head, "number")) return null;
  return {
    t: "events",
    events: m.events,
    seq: m.seq,
    ...(typeof m.hub === "string" ? { hub: m.hub } : {}),
    ...(typeof m.head === "number" ? { head: m.head } : {}),
  };
}

/** A message from the hub; null if it isn't one. */
export function parseHub(raw: unknown): HubSaid | null {
  let m: unknown;
  try {
    m = JSON.parse(typeof raw === "string" ? raw : "");
  } catch {
    return null;
  }
  if (!isRecord(m)) return null;
  if (m.t === "events") return events(m);
  if (m.t === "ack") {
    const ids = Array.isArray(m.ids) ? m.ids.filter((x): x is string => typeof x === "string") : [];
    return { t: "ack", ids };
  }
  if (m.t === "behind" && typeof m.seq === "number") return { t: "behind", seq: m.seq };
  if (m.t === "error") return { t: "error", message: String(m.message) };
  return null;
}
