// What the extension's pieces say to each other (content script and UI pages → service worker),
// and the shapes the note-agent server sends back (server/src/gates.ts: gateConfig, recordOpen).

export interface WarrantStats {
  /** Completed episodes (pre and post) for this warrant on this gate. */
  n: number;
  meanDelta: number | null;
}

/** One gate as the server compiles it for this week (GET /gate/config). */
export interface Gate {
  id: string;
  label: string;
  /** This week's form, e.g. "baseline", "substitute-first", "hold-5s", "delta-history". */
  form: string;
  warrants: string[];
  substitute: string;
  durations: number[];
  /** Hostname suffixes to gate; twitter has a builtin fallback. */
  match?: string[];
  stats: Partial<Record<string, WarrantStats>>;
}

export interface GateConfig {
  week: string;
  gates: Gate[];
}

/** What the gate page needs to render (gate.ui.init). */
export type GateUi = Pick<Gate, "label" | "form" | "warrants" | "stats" | "substitute"> & { durations?: number[] };

/** POST /gate/open's answer. */
export interface OpenReply {
  ok: boolean;
  form: string;
  message: string;
}

/** An open episode, mirrored in session storage for the check-in and the post ping. */
export interface Episode {
  openedAt: number;
  pre: number;
  warrant: string;
  plan: number | null;
  pinging?: boolean;
}

export type Message =
  | { type: "gate.check"; host: string }
  | { type: "gate.ui.init"; gate: string }
  | { type: "gate.open"; gate: string; warrant: string; pre: number; plan?: number }
  | { type: "gate.episode"; gate: string }
  | { type: "gate.checkin"; gate: string; state: number; more: number }
  | { type: "gate.close"; gate: string; post?: number }
  | { type: "gate.leave"; gate: string; post?: number };

/** Service worker → content script. */
export interface InjectMessage {
  type: "gate.inject";
  query: string;
}

/** UI page → service worker. Null when the worker can't answer (it's reloading, say): degrade open. */
export function send<T = unknown>(msg: Message): Promise<T | null> {
  return chrome.runtime.sendMessage<Message, T | null>(msg).catch(() => null);
}
