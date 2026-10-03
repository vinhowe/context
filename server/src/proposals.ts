// The proposal backlog: what the settle run drafts, what the overlay approves.
// Persisted (a restart must not forget offers or re-make declined ones). Rules:
// - a proposal is an INTENT ("add \"milk\" to shopping list.md"), never a diff —
//   approval applies it fresh against the files as they are then
// - unapproved proposals expire silently (3 days): silence means no
// - anything ever proposed is remembered by content and never proposed again

import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { randomUUID, createHash } from "node:crypto";
import { join } from "node:path";
import { config } from "./config.js";
import { capture } from "./narrow.js";

export interface Proposal {
  id: string;
  intent: string; // one line, imperative, e.g. 'add "milk" to shopping list.md under ## Inbox'
  source: string; // vault-relative note it came from
  createdAt: string;
  /** Declined proposals stay visible (dimmed) until they expire — "dismissed" is durable
   *  truth on the server, not a local flag that a re-summon or re-proposal can undo. */
  status?: "pending" | "declined";
}

const EXPIRE_MS = 3 * 24 * 3600 * 1000;
const PATH = join(config.dataDir, "proposals.json");

interface Store {
  pending: Proposal[];
  /** Content-hashes of everything ever proposed — expiry/decline must be durable. */
  seen: string[];
}

function load(): Store {
  try {
    const s = JSON.parse(readFileSync(PATH, "utf8")) as Partial<Store>; // our own file (save)
    return { pending: s.pending ?? [], seen: s.seen ?? [] };
  } catch {
    return { pending: [], seen: [] };
  }
}

const store: Store = load();

function save(): void {
  void writeFile(PATH, JSON.stringify(store, null, 2)).catch(() => undefined);
}

/** Dedupe key. The settle run rephrases freely ("add \"Butter\" to shopping list.md" vs
 *  "... as an unchecked item"), so exact text re-proposes the same item. Key on what's
 *  invariant: the quoted item(s) + the target note, when both are present. */
export function intentKey(intent: string): string {
  const s = intent.trim().toLowerCase();
  const quoted = [...s.matchAll(/["“”']([^"“”']+)["“”']/g)].map((m) => capture(m, 1).trim()).sort();
  const target = (/[\w][\w .-]*\.md/.exec(s))?.[0]?.trim();
  return quoted.length && target ? `${quoted.join("|")}→${target}` : s;
}
const hash = (intent: string): string => createHash("sha256").update(intentKey(intent), "utf8").digest("hex");

/** Add a proposal unless this intent (by content) was ever proposed before. */
export function addProposal(intent: string, source: string): Proposal | null {
  const h = hash(intent);
  if (store.seen.includes(h)) return null;
  // Also guard against anything currently in the store (pending OR declined) by invariant
  // key — covers items recorded before the key scheme changed.
  const key = intentKey(intent);
  if (store.pending.some((p) => intentKey(p.intent) === key)) return null;
  store.seen.push(h);
  if (store.seen.length > 5000) store.seen = store.seen.slice(-4000);
  const p: Proposal = { id: randomUUID(), intent, source, createdAt: new Date().toISOString() };
  store.pending.push(p);
  save();
  return p;
}

/** Current pending proposals; silently drops expired ones on the way. */
export function pendingProposals(): Proposal[] {
  const now = Date.now();
  const before = store.pending.length;
  store.pending = store.pending.filter((p) => now - Date.parse(p.createdAt) < EXPIRE_MS);
  if (store.pending.length !== before) save();
  return store.pending;
}

/** Mark declined: stays in the list (dimmed) until natural expiry, never re-proposed. */
export function declineProposal(id: string): void {
  const p = store.pending.find((x) => x.id === id);
  if (p && p.status !== "declined") {
    p.status = "declined";
    save();
  }
}

/** Remove on approval — returns the proposal if it was still pending. */
export function takeProposal(id: string): Proposal | null {
  const p = store.pending.find((x) => x.id === id) ?? null;
  if (p) {
    store.pending = store.pending.filter((x) => x.id !== id);
    save();
  }
  return p;
}
