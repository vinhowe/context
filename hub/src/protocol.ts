// The sync protocol between devices and the hub, shared by both sides (the sidebar imports this
// as @note-agent/hub/protocol), so they agree by construction. See hub.ts for the conversation.

/** All the hub needs of an event: an id, a time, a type. The rest is the device's business. */
export interface HubEvent {
  id: string;
  at: string;
  type: string;
}

/** Device → hub. A push that says `after` (the seq it follows) is taken only if the hub has
 *  nothing past that (else `behind`, and nothing stored): so a device can know each of its
 *  events' place in the one order before it counts them as kept (LiveStore, docs/livestore.md).
 *  One that doesn't say (the phone) is taken as it comes. */
export type ClientMessage<E = HubEvent> =
  { t: "hello"; device: string; after: number } | { t: "push"; events: E[]; after?: number };

/** Hub → device. `seq` is the hub's sequence number of the batch's last event. `hub` names this
 *  hub's log: it changes only when the log is started again (a dev hub reset), so a device that
 *  knew another one knows its own copy and its seq belong to a log that's gone. (A hub from
 *  before logs were named doesn't say.) */
export type HubMessage<E = HubEvent> =
  /** `head`, on catching up: how far the log went when it began (a device at it is caught up). */
  | { t: "events"; events: E[]; seq: number; hub?: string; head?: number }
  | { t: "ack"; ids: string[] }
  /** A push that said `after` when the hub was already at `seq`: nothing stored. */
  | { t: "behind"; seq: number; after: number }
  | { t: "error"; message: string };

/** Screenshots and other assets are stored by content: `<sha256>.<ext>`. */
export const ASSET_NAME = /^[a-f0-9]{64}\.[a-z0-9]{1,8}$/;
export const assetName = (a: { sha: string; ext: string }): string => `${a.sha}.${a.ext}`;

const MAX_ID = 64;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** A fact in the envelope before vocabulary 2, which carried `v` (apps/sidebar/docs/vocabulary.md):
 *  from a client that wasn't updated, so not taken (the vocabulary itself isn't the hub's to know). */
export const olderEnvelope = (e: unknown): boolean => isRecord(e) && "v" in e;

export function isEvent(e: unknown): e is HubEvent {
  return (
    isRecord(e) &&
    !olderEnvelope(e) &&
    typeof e.id === "string" &&
    e.id.length > 0 &&
    e.id.length <= MAX_ID &&
    typeof e.at === "string" &&
    typeof e.type === "string"
  );
}

/** A device's message, checked; null if it isn't one. */
export function parseClientMessage(raw: string): ClientMessage<unknown> | null {
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(m)) return null;
  if (m.t === "hello")
    return {
      t: "hello",
      device: typeof m.device === "string" ? m.device : "?",
      after: typeof m.after === "number" ? m.after : 0,
    };
  if (m.t === "push" && Array.isArray(m.events))
    return { t: "push", events: m.events as unknown[], ...(typeof m.after === "number" ? { after: m.after } : {}) };
  return null;
}
