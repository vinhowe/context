import type { DocumentRequest, DocumentResponse } from "./documents.js";
export * from "./documents.js";

// Wire protocol shared between the overlay (Electron/Svelte) and the server (neutron).
// The markdown file in the Obsidian vault is the only source of truth; everything
// here is coordination state, never user-facing prose.

export const PROTOCOL_VERSION = 1;

/** A note the agent can edit. `today` resolves server-side to the current daily note. */
export type NoteTarget =
  | { kind: "today" }
  | { kind: "path"; path: string }; // vault-relative path, e.g. "2026-07-08.md" or "NOTES.md"

export type RunStatus =
  | "running"
  | "done"
  | "error"
  | "reverted"
  | "canceled";

/** A structural action the agent proposes that needs the user's confirmation. */
export type PendingAction =
  | { kind: "create_note"; path: string; title: string } // vault-relative path
  | { kind: "move_note"; from: string; to: string } // move to a different folder (same name)
  | { kind: "create_spec"; path: string; content: string; summary: string }; // a scheduled spec

/**
 * A single entry in a session's ordered transcript. The transcript is a flat,
 * chronological list — user turns, agent messages, tool calls, and per-turn diffs
 * are all events, rendered in order (Claude Code / Codex style).
 */
export interface RunEvent {
  at: string; // ISO timestamp (stamped server-side)
  id?: string; // codex item id; lets the UI upsert an in-progress step in place
  phase?: "started" | "completed"; // for stepwise items (commands)
  kind:
    | "user_message" // a turn the user submitted (initial capture or follow-up)
    | "agent_message"
    | "command"
    | "file_change"
    | "diff" // the unified diff produced by a turn
    | "notify" // a spec-authored message (reminder/nudge), shown as a card
    | "reasoning"
    | "info";
  text?: string; // user_message / agent_message / info / reasoning / diff / notify
  command?: string[]; // command
  exitCode?: number; // command
  output?: string; // command aggregated output (may be truncated)
  paths?: string[]; // file_change: affected vault-relative paths
  suggestions?: string[]; // notify: agent-suggested quick replies (chips)
  open?: string; // notify: vault path to open in Obsidian on click (instead of the session)
  status?: string; // codex item status
}

export interface TokenUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
}

/** How a run was billed, for the cost/usage surface. */
export interface RunBilling {
  mode: "subscription" | "api";
  usage: TokenUsage;
  // Present only when mode === "api": provider + computed dollar cost.
  provider?: "openai" | "anthropic";
  model?: string;
  costUsd?: number;
}

/** A message the user sent into a run (the initial prompt, then any retries). */
export interface RunTurn {
  at: string;
  text: string;
  imageNames?: string[];
}

/** One agent edit session against one note. Persisted forever. */
export interface RunRecord {
  id: string;
  threadId: string | null; // Codex thread/session id; resume handle for retries
  /** Who started it: a user submission, or the scheduler firing a spec's wake. */
  initiator: "user" | "scheduled" | "system"; // system = settle/apply runs (quiet, never dead-man scanned)
  target: NoteTarget;
  notePath: string; // resolved absolute vault path at run time (the spec, when scheduled)
  status: RunStatus;
  turns: RunTurn[]; // prompt + retries, in order
  events: RunEvent[]; // streamed steps
  baselineSha: string | null; // sha256 of note content before the agent touched it
  postSha: string | null; // sha256 after the agent's write
  diff: string | null; // unified diff baseline -> post
  billing: RunBilling | null;
  summary: string | null; // agent's closing message, for the notification
  /** The agent's one-line `wrap_up` recap — what future bar runs see of this exchange.
   *  Null on runs from before the tool existed (they fall back to `summary`). */
  recap?: string | null;
  error: string | null;
  pendingAction: PendingAction | null; // a proposed action awaiting confirmation
  createdAt: string;
  updatedAt: string;
}

// ---- Client -> Server ---------------------------------------------------

export type ClientMessage =
  | DocumentRequest
  | { type: "hello"; protocol: number }
  /** Fire a new edit. Defaults to today's daily note. */
  | {
      type: "submit";
      text: string;
      target?: NoteTarget;
      images?: { name: string; dataBase64: string }[];
      /** Delivery receipt id: the server acks it and dedupes resends carrying the same
       *  id — so a green-but-dead socket can never silently swallow a capture. */
      clientId?: string;
    }
  /** Continue a session: resume the same Codex thread with another message,
   *  editing the note further from its current state (no reset). The message line. */
  | { type: "followUp"; runId: string; text: string; clientId?: string }
  /** Confirm a run's pending action (e.g. create the proposed note). */
  | { type: "confirmAction"; runId: string }
  /** Reset the note to the run's baseline and re-run with feedback (same Codex thread). */
  | { type: "retry"; runId: string; feedback: string }
  /** Revert the note to the run's baseline (only if not dirtied since). */
  | { type: "revert"; runId: string }
  | { type: "cancel"; runId: string }
  /** Ask for the full run history (most recent first). */
  | { type: "listRuns"; limit?: number }
  /** Approve an intake proposal: apply its intent fresh against current files. */
  | { type: "proposal.approve"; id: string }
  /** Decline an intake proposal (it will never be re-proposed). */
  | { type: "proposal.decline"; id: string }
  /** Process hand edits now instead of waiting out the settle window (⌘P). */
  | { type: "settle.flush" }
  /** "Open today" (⌥⇧Space): the server ensures today's daily note exists (created from
   *  `_templates/daily.md` — the backend is the only creator) and answers `daily.ready`. */
  | { type: "open_daily" }
  /** A thread op from the bar's `>` mode (docs/threads.md). Deterministic, no LLM; answered
   *  with a correlated `thread.result` and followed by a `threads.state` broadcast. */
  | { type: "thread.op"; id: number; op: ThreadOp; text?: string };

/** A settle-run draft: an intake intent awaiting approval in the overlay. */
export interface IntakeProposal {
  id: string;
  intent: string;
  source: string; // vault-relative note it came from
  createdAt: string;
  status?: "pending" | "declined"; // declined = dismissed, shown dimmed until it expires
}

// ---- Server -> Client ---------------------------------------------------

export type ServerMessage =
  | DocumentResponse
  | { type: "hello"; protocol: number }
  | { type: "run.started"; run: RunRecord }
  | { type: "run.event"; runId: string; event: RunEvent }
  | { type: "run.updated"; run: RunRecord } // status/diff/billing settled
  | { type: "run.error"; runId: string; message: string }
  /** Note was manually edited since the last agent write -> reset/revert refused. */
  | { type: "note.dirty"; notePath: string; dirty: boolean }
  /** Tell the overlay to open a note in the Obsidian app. When create is set, the
   *  overlay ensures the file exists locally (on photon) first, to beat sync latency. */
  | { type: "open_note"; path: string; create?: boolean; title?: string }
  /** Tell the overlay to move a note locally (on photon) then open it at the destination. */
  | { type: "move_note"; from: string; to: string }
  /** Reply to `open_daily`: today's note exists server-side with exactly this content. The
   *  overlay may mirror those bytes locally (beats sync latency, reconciles cleanly) and open. */
  | { type: "daily.ready"; path: string; content: string; created: boolean }
  /** Derived thread stack (sent on hello, after every op, and when a daily note changes). */
  | { type: "threads.state"; state: ThreadsState }
  /** Correlated reply to `thread.op`. */
  | { type: "thread.result"; id: number; state?: ThreadsState; error?: string }
  /** A spec-authored message to surface to the user (e.g. a reminder). Always delivered;
   *  clicking opens the session (runId); suggestions become native action buttons. */
  | { type: "notify"; runId: string; body: string; suggestions?: string[]; open?: string }
  /** Delivery receipt for a clientId-tagged message — the sender may forget it now. */
  | { type: "ack"; clientId: string }
  /** A vault note's content changed on disk (hand edit, sync, or a run's write).
   *  Surfaces projecting that note should re-`get`; sha lets them skip echoes. */
  | { type: "note.changed"; path: string; sha: string }
  /** The current intake-proposal backlog (sent on hello and on every change). */
  | { type: "proposals"; items: IntakeProposal[] }
  /** Hand-edited notes waiting for the settle window (ambient indicator in the overlay). */
  | {
      type: "settle.state";
      files: { path: string; added: number; removed: number }[];
      fireAt: string | null;
    }
  | { type: "runs.list"; runs: RunRecord[] };

// ---- Threads (docs/threads.md) -------------------------------------------------------------

export type ThreadStatus = "active" | "waiting" | "parked" | "done";
export type ThreadOp = "get" | "cue" | "wait" | "new" | "go" | "done" | "park";

/** One thread as derived from its daily-note sections. Nothing here is stored. */
export interface Thread {
  name: string;
  slug: string;
  status: ThreadStatus;
  parent: string | null; // spawned-from (the `from:` line)
  startedDay: string; // YYYY-MM-DD
  days: string[]; // days carrying a section, in order
  lastAt: string; // "YYYY-MM-DD HH:MM" of the last stamped line
  lastLine: string; // that line's text
  cue: string; // last plain (non-mark) line — the resumption cue
  wait: { what: string; untilLocal: string | null; until: string | null } | null;
}

export interface ThreadsState {
  threads: Thread[]; // live (not done), newest touch first
  current: string | null; // name
  day: string;
}

/** Tiny fuzzy match for thread names: prefix > word-prefix > substring > subsequence. 0 = no match. */
export function fuzzyScore(query: string, name: string): number {
  const q = query.trim().toLowerCase();
  const n = name.toLowerCase();
  if (!q) return 0;
  if (n === q) return 120;
  if (n.startsWith(q)) return 100;
  if (n.split(/\s+/).some((w) => w.startsWith(q))) return 80;
  if (n.includes(q)) return 60;
  let i = 0;
  let first = -1;
  let last = -1;
  for (let j = 0; j < n.length && i < q.length; j++) {
    if (n[j] === q[i]) {
      if (first < 0) first = j;
      last = j;
      i++;
    }
  }
  if (i < q.length) return 0;
  const spread = last - first + 1;
  return Math.max(1, 30 - (spread - q.length));
}
