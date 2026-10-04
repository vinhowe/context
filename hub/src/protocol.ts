// The sync protocol between devices and the hub, shared by both sides (the sidebar imports this
// as @note-agent/hub/protocol), so they agree by construction. See hub.ts for the conversation.

/** All the hub needs of an event: an id, a time, a type. The rest is the device's business. */
export interface HubEvent {
  id: string;
  at: string;
  type: string;
}

/** Device → hub. */
export type ClientMessage<E = HubEvent> = { t: "hello"; device: string; after: number } | { t: "push"; events: E[] };

/** Hub → device. `seq` is the hub's sequence number of the batch's last event. */
export type HubMessage<E = HubEvent> =
  { t: "events"; events: E[]; seq: number } | { t: "ack"; ids: string[] } | { t: "error"; message: string };

/** Screenshots and other assets are stored by content: `<sha256>.<ext>`. */
export const ASSET_NAME = /^[a-f0-9]{64}\.[a-z0-9]{1,8}$/;
export const assetName = (a: { sha: string; ext: string }): string => `${a.sha}.${a.ext}`;

const MAX_ID = 64;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

export function isEvent(e: unknown): e is HubEvent {
  return (
    isRecord(e) &&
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
  if (m.t === "push" && Array.isArray(m.events)) return { t: "push", events: m.events as unknown[] };
  return null;
}
