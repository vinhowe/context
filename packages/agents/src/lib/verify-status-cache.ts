// Last-known verify build status cache keyed by issue commit/app fingerprint and deployment snapshot.
// Prevents transient "unchecked" gaps (and header flashes) when an issue leaves and re-enters Verify
// (e.g. close + undo) while deployments and the issue's verified commit are unchanged.
import type { Issue } from "@context/issues/core";

import type { BuildInfo, VerifyBuildStatus } from "./verify-status";

export interface VerifyStatusesSnapshot {
  readonly statuses: Record<string, VerifyBuildStatus>;
  readonly deploymentSignature: string | null;
}

interface CachedVerifyEntry {
  readonly fingerprint: string;
  readonly deploymentSignature: string | null;
  readonly buildSignature: string;
  readonly status: VerifyBuildStatus;
}

export interface VerifyStatusCacheState {
  readonly deploymentSignature: string | null;
  readonly buildSignature: string;
  readonly live: Readonly<Partial<Record<string, VerifyBuildStatus>>>;
  readonly entries: Readonly<Partial<Record<string, CachedVerifyEntry>>>;
}

const HEX_SHA_RE = /^[0-9a-f]{7,40}$/i;
const COMMIT_NOTE_RE = /\bcommit\s+([0-9a-f]{7,40})\b/i;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const optStr = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const validSha = (v: unknown): string => {
  const s = optStr(v);
  return s.length <= 40 && HEX_SHA_RE.test(s) ? s.toLowerCase() : "";
};

function buildInfoSignature(info: BuildInfo | null | undefined): string {
  return `${info?.runningSha ?? ""}|${info?.stagedSha ?? ""}`;
}

function deploymentRecordKey(raw: unknown): string | null {
  if (!isRecord(raw)) return null;
  const app = optStr(raw.app);
  const runningSha = optStr(raw.runningSha);
  if (!app || !runningSha) return null;
  return `${app}:${optStr(raw.device)}:${runningSha}:${optStr(raw.stagedSha)}`;
}

/** Stable signature for a `/issues/verify-status` or SSE `deployments` deployment array (ignores timestamps). */
export function deploymentsSignature(raw: unknown): string | null {
  if (!Array.isArray(raw)) return null;
  const keys: string[] = [];
  for (const item of raw) {
    const key = deploymentRecordKey(item);
    if (key) keys.push(key);
  }
  keys.sort();
  return keys.join("|");
}

function latestCommitIn(items: readonly { readonly commit?: string | undefined }[]): string {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const sha = validSha(items[i]?.commit);
    if (sha) return sha;
  }
  return "";
}

function noteCommitKey(notes: readonly { readonly commit?: string | undefined; readonly text: string }[]): string {
  const direct = latestCommitIn(notes);
  if (direct) return direct;
  const lastText = notes.at(-1)?.text;
  const match = lastText ? COMMIT_NOTE_RE.exec(lastText) : null;
  return match?.[1] ? match[1].toLowerCase() : "";
}

/**
 * Fingerprint matching `hub/src/deployments.ts`'s effective commit resolution:
 * commitless re-verify ops (like undo) append an empty verification round and clear
 * `verifiedCommit`, so the fingerprint tracks effective SHAs rather than raw round count.
 */
function issueVerifyFingerprint(issue: Pick<Issue, "app" | "verifiedCommit" | "verifications" | "notes">): string {
  const verifications = issue.verifications ?? [];
  const effectiveCommit = validSha(issue.verifiedCommit) || latestCommitIn(verifications) || noteCommitKey(issue.notes);
  const distinctCommits: string[] = [];
  const seen = new Set<string>();
  const addSha = (sha: string) => {
    if (!sha || seen.has(sha)) return;
    seen.add(sha);
    distinctCommits.push(sha);
  };
  addSha(effectiveCommit);
  for (const v of verifications) addSha(validSha(v.commit));
  return `${issue.app ?? ""}|${effectiveCommit}|${distinctCommits.join(",")}`;
}

export function createVerifyStatusCache(buildInfo: BuildInfo | null = null): VerifyStatusCacheState {
  return {
    deploymentSignature: null,
    buildSignature: buildInfoSignature(buildInfo),
    live: {},
    entries: {},
  };
}

/** Update viewer build info; invalidates cached entries if running/staged SHAs changed. */
export function withVerifyBuildInfo(
  cache: VerifyStatusCacheState,
  buildInfo: BuildInfo | null,
): VerifyStatusCacheState {
  const nextBuild = buildInfoSignature(buildInfo);
  if (nextBuild === cache.buildSignature) return cache;
  return {
    deploymentSignature: cache.deploymentSignature,
    buildSignature: nextBuild,
    live: cache.live,
    entries: {},
  };
}

/** Update deployment signature from an SSE `deployments` event without flashing currently-live rows. */
export function withVerifyDeploymentsEvent(
  cache: VerifyStatusCacheState,
  rawEventData: string,
): VerifyStatusCacheState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawEventData);
  } catch {
    return cache;
  }
  if (!isRecord(parsed)) return cache;
  const nextSig = deploymentsSignature(parsed.deployments);
  if (nextSig === null || nextSig === cache.deploymentSignature) return cache;
  return {
    deploymentSignature: nextSig,
    buildSignature: cache.buildSignature,
    live: cache.live,
    entries: {},
  };
}

function preserveValidEntries(
  entries: Readonly<Partial<Record<string, CachedVerifyEntry>>>,
  deploymentSignature: string | null,
  buildSignature: string,
): Record<string, CachedVerifyEntry> {
  const kept: Record<string, CachedVerifyEntry> = {};
  for (const [id, entry] of Object.entries(entries)) {
    if (entry?.deploymentSignature === deploymentSignature && entry.buildSignature === buildSignature) {
      kept[id] = entry;
    }
  }
  return kept;
}

/**
 * Record a fresh `/issues/verify-status` snapshot while keeping prior entries for issues that
 * left Verify, as long as deployments and viewer build info are unchanged.
 */
export function recordVerifyStatuses(
  cache: VerifyStatusCacheState,
  byId: ReadonlyMap<string, Issue>,
  snapshot: VerifyStatusesSnapshot,
): VerifyStatusCacheState {
  const nextDeployment = snapshot.deploymentSignature ?? cache.deploymentSignature;
  const entries = preserveValidEntries(cache.entries, nextDeployment, cache.buildSignature);
  for (const [id, status] of Object.entries(snapshot.statuses)) {
    const issue = byId.get(id);
    if (!issue) continue;
    entries[id] = {
      fingerprint: issueVerifyFingerprint(issue),
      deploymentSignature: nextDeployment,
      buildSignature: cache.buildSignature,
      status,
    };
  }
  return {
    deploymentSignature: nextDeployment,
    buildSignature: cache.buildSignature,
    live: snapshot.statuses,
    entries,
  };
}

function entryMatches(entry: CachedVerifyEntry, issue: Issue, cache: VerifyStatusCacheState): boolean {
  return (
    entry.deploymentSignature === cache.deploymentSignature &&
    entry.buildSignature === cache.buildSignature &&
    entry.fingerprint === issueVerifyFingerprint(issue)
  );
}

/** Resolve effective verify statuses for current Verify issues, falling back to valid cached entries. */
export function resolveVerifyStatuses(
  verifyIssues: readonly Issue[],
  cache: VerifyStatusCacheState,
): Record<string, VerifyBuildStatus> {
  const out: Record<string, VerifyBuildStatus> = {};
  for (const issue of verifyIssues) {
    const entry = cache.entries[issue.id];
    if (entry) {
      if (entryMatches(entry, issue, cache)) out[issue.id] = entry.status;
    } else {
      const liveStatus = cache.live[issue.id];
      if (liveStatus) out[issue.id] = liveStatus;
    }
  }
  return out;
}
